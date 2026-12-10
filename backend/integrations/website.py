"""Récupération SÛRE et analyse d'un ancien site (pages HTML + images).

Sécurité (SSRF) : l'URL vient de données scrapées, donc non fiable. Avant CHAQUE requête (et
chaque redirection, suivie à la main) l'hôte est résolu et refusé si une adresse n'est pas
publique (localhost, réseaux privés, metadata cloud 169.254.169.254, IPv6 locale…).
Seuls http/https et les ports 80/443 sont autorisés.
Limite connue : la résolution DNS est refaite par httpx à la connexion (fenêtre de « DNS
rebinding » théorique) ; le backend ne détient aucun secret joignable depuis ces hôtes.

L'analyse HTML utilise uniquement ``html.parser`` (stdlib).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
import ipaddress
import logging
import re
import socket
from typing import Literal
import unicodedata
from urllib.parse import urldefrag, urljoin, urlsplit
from urllib.robotparser import RobotFileParser

from html.parser import HTMLParser

import httpx

from core.booking import booking_url
from core.config import get_settings

logger = logging.getLogger("vitro.website")



def robots_agent() -> str:
    """Nom du robot (jeton de marque sans espaces + « Bot »)."""
    return f"{get_settings().brand_token}Bot"


def user_agent() -> str:
    settings = get_settings()
    return f"Mozilla/5.0 (compatible; {robots_agent()}/1.0; +https://{settings.effective_marketing_domain})"


REQUEST_TIMEOUT_S = 10.0
OVERALL_TIMEOUT_S = 30.0
MAX_HTML_BYTES = 2 * 1024 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_ROBOTS_BYTES = 512 * 1024
MAX_SITEMAP_BYTES = 1024 * 1024
MAX_REDIRECTS = 4
MAX_INTERNAL_PAGES = 4
ALLOWED_PORTS = frozenset({80, 443})
_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})

Resolver = Callable[[str, int], Awaitable[list[str]]]
FetchKind = Literal["html", "image", "robots", "sitemap"]


_NUMERIC_HOST = re.compile(r"(?:0[xX][0-9a-fA-F]+|[0-9]+)(?:\.(?:0[xX][0-9a-fA-F]+|[0-9]+))*")
_BLOCKED_V6 = (ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("2002::/16"))


def _is_public(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return ip.ipv4_mapped.is_global
        if any(ip in network for network in _BLOCKED_V6):  # NAT64 et 6to4 embarquent une IPv4 arbitraire
            return False
    return ip.is_global


class WebFetchError(RuntimeError):
    """Récupération impossible (réseau, taille, type de contenu, robots…)."""


class UnsafeUrlError(WebFetchError):
    """URL refusée par la protection SSRF."""


async def system_resolver(host: str, port: int) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


@dataclass(frozen=True, slots=True)
class Fetched:
    url: str  # URL finale (après redirections)
    content: bytes
    content_type: str


def _strip_www(host: str) -> str:
    host = host.lower().rstrip(".")
    return host[4:] if host.startswith("www.") else host


class WebFetcher:
    """Client HTTP sécurisé au-dessus d'un ``httpx.AsyncClient`` (``follow_redirects=False``)."""

    def __init__(self, client: httpx.AsyncClient, resolver: Resolver | None = None) -> None:
        self._client = client
        self._resolver: Resolver = resolver or system_resolver

    async def check_url(self, url: str) -> str:
        """Valide l'URL et renvoie l'adresse IP publique retenue (celle qui sera réellement jointe).

        Lève ``UnsafeUrlError`` si l'URL n'est pas une cible publique autorisée.
        """
        try:
            parts = urlsplit(url)
            port = parts.port
            host = parts.hostname
        except (ValueError, UnicodeError) as exc:
            raise UnsafeUrlError(f"URL invalide : {url[:100]}") from exc
        if parts.scheme not in ("http", "https"):
            raise UnsafeUrlError(f"Schéma refusé : {parts.scheme or '(vide)'}")
        if parts.username or parts.password:
            raise UnsafeUrlError("Identifiants dans l'URL refusés")
        if not host:
            raise UnsafeUrlError("Hôte manquant")
        if port is not None and port not in ALLOWED_PORTS:
            raise UnsafeUrlError(f"Port refusé : {port}")
        effective_port = port or (443 if parts.scheme == "https" else 80)
        try:
            addresses = [str(ipaddress.ip_address(host))]
        except ValueError:
            if _NUMERIC_HOST.fullmatch(host):  # ex. 2130706433 ou 0x7f.1 : écritures ambiguës d'une IP
                raise UnsafeUrlError("Adresse IP non canonique refusée") from None
            try:
                addresses = await self._resolver(host, effective_port)
            except (OSError, UnicodeError) as exc:
                raise WebFetchError(f"Résolution DNS impossible pour {host}") from exc
        if not addresses:
            raise WebFetchError(f"Aucune adresse pour {host}")
        for address in addresses:
            try:
                ip = ipaddress.ip_address(address.split("%")[0])
            except ValueError as exc:
                raise UnsafeUrlError(f"Adresse illisible pour {host}") from exc
            if not _is_public(ip):
                raise UnsafeUrlError(f"Adresse non publique refusée pour {host}")
        return addresses[0].split("%")[0]

    async def get(self, url: str, kind: FetchKind) -> Fetched:
        try:
            async with asyncio.timeout(OVERALL_TIMEOUT_S):
                return await self._get(url, kind)
        except TimeoutError as exc:
            raise WebFetchError(f"Délai dépassé : {url[:100]}") from exc

    async def _get(self, url: str, kind: FetchKind) -> Fetched:
        limit = {"html": MAX_HTML_BYTES, "image": MAX_IMAGE_BYTES, "robots": MAX_ROBOTS_BYTES, "sitemap": MAX_SITEMAP_BYTES}[kind]
        accept = "image/*" if kind == "image" else "text/html,text/plain;q=0.8,*/*;q=0.5"
        current = url
        for _ in range(MAX_REDIRECTS + 1):
            ip = await self.check_url(current)
            try:
                parts = urlsplit(current)
                host = parts.hostname or ""
                default_port = 443 if parts.scheme == "https" else 80
                host_header = host if parts.port in (None, default_port) else f"{host}:{parts.port}"
                # L'IP validée est épinglée : pas de seconde résolution DNS (anti DNS-rebinding).
                pinned = httpx.URL(current).copy_with(host=ip)
                extensions = {"sni_hostname": host} if parts.scheme == "https" else {}
                async with self._client.stream(
                    "GET",
                    pinned,
                    headers={"User-Agent": user_agent(), "Accept": accept, "Host": host_header},
                    timeout=REQUEST_TIMEOUT_S,
                    follow_redirects=False,
                    extensions=extensions,
                ) as response:
                    if response.status_code in _REDIRECT_CODES:
                        location = response.headers.get("location")
                        if not location:
                            raise WebFetchError(f"Redirection sans destination ({response.status_code})")
                        current = urldefrag(urljoin(current, location))[0]  # relative à l'URL d'origine
                        continue
                    if response.status_code != 200:
                        raise WebFetchError(f"HTTP {response.status_code} pour {current[:100]}")
                    content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
                    if kind == "html" and content_type != "text/html" and content_type != "application/xhtml+xml":
                        raise WebFetchError(f"Type de contenu refusé : {content_type or 'inconnu'}")
                    if kind == "image" and not content_type.startswith("image/"):
                        raise WebFetchError(f"Type de contenu refusé : {content_type or 'inconnu'}")
                    declared = response.headers.get("content-length")
                    if declared and declared.isdigit() and int(declared) > limit:
                        raise WebFetchError(f"Contenu trop volumineux ({declared} octets)")
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > limit:
                            raise WebFetchError(f"Contenu trop volumineux (> {limit} octets)")
                        chunks.append(chunk)
                    return Fetched(url=current, content=b"".join(chunks), content_type=content_type)
            except httpx.HTTPError as exc:
                raise WebFetchError(f"Erreur réseau : {type(exc).__name__}") from exc
            except (httpx.InvalidURL, UnicodeError, ValueError) as exc:
                raise WebFetchError(f"URL invalide : {current[:100]}") from exc
        raise WebFetchError("Trop de redirections")


def decode_html(data: bytes, content_type_charset: str | None = None) -> str:
    for encoding in (content_type_charset, "utf-8"):
        if not encoding:
            continue
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("cp1252", errors="replace")


# -----------------------------------------------------------------------------
# Analyse HTML
# -----------------------------------------------------------------------------

_SKIP_TAGS = frozenset({"script", "style", "noscript", "svg", "head", "template"})
_BG_URL = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE)


@dataclass(slots=True)
class ImageRef:
    url: str
    alt: str | None = None


@dataclass(slots=True)
class LinkRef:
    url: str
    text: str


def _srcset_best(srcset: str) -> str | None:
    best: tuple[float, str] | None = None
    for piece in srcset.split(","):
        tokens = piece.split()
        if not tokens:
            continue
        weight = 1.0
        if len(tokens) > 1:
            match = re.fullmatch(r"(\d+(?:\.\d+)?)[wx]", tokens[1])
            if match:
                weight = float(match.group(1))
        if best is None or weight > best[0]:
            best = (weight, tokens[0])
    return best[1] if best else None


_MAX_LABEL = 120
# Mots d'interface ou de réseaux sociaux : un libellé qui en contient un n'est jamais un nom de produit.
_UI_LABEL_WORDS = frozenset({
    "facebook", "instagram", "tiktok", "youtube", "linkedin", "twitter", "pinterest", "whatsapp", "panier", "cart",
    "menu", "recherche", "rechercher", "search", "compte", "account", "connexion", "login", "fermer", "close",
    "ouvrir", "suivant", "precedent", "next", "previous", "retour", "accueil", "home", "partager", "share",
})
_GENERIC_LABELS = frozenset({"", "image", "images", "logo", "photo", "photos", "img", "picture", "icon", "icone"})


class _PageParser(HTMLParser):
    def __init__(self, base_url: str = "") -> None:
        super().__init__(convert_charrefs=True)
        self.images: list[tuple[str, str | None]] = []  # URL brute, alt
        self._base_url = base_url
        self.links: list[tuple[str, str]] = []
        self.text_parts: list[str] = []
        self._skip = 0
        self._open_link: list[str] | None = None
        self._open_href: str | None = None
        self._open_aria: str = ""
        self._open_img_alt: str = ""
        self._open_has_img = False
        self._last_label: tuple[str, int] | None = None  # (href, len(text_parts) après insertion)
        self._nav_texts: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag == "meta":
            if a.get("property", "").lower() in ("og:image", "og:image:url") and a.get("content"):
                self.images.append((a["content"], None))
            return
        if tag in _SKIP_TAGS:
            self._skip += 1
            return
        if tag == "img":
            alt = a.get("alt")
            if self._open_link is not None:
                self._open_has_img = True
            if self._open_link is not None and not self._open_img_alt and alt and alt.strip():
                self._open_img_alt = alt
            for key in ("src", "data-src", "data-lazy-src"):
                if a.get(key):
                    self.images.append((a[key], alt))
            if a.get("srcset"):
                best = _srcset_best(a["srcset"])
                if best:
                    self.images.append((best, alt))
        elif tag == "source":
            if a.get("srcset"):
                best = _srcset_best(a["srcset"])
                if best:
                    self.images.append((best, None))
        elif tag == "a" and a.get("href"):
            self._finish_link()
            self._open_link = []
            self._open_href = a["href"]
            self._open_aria = a.get("aria-label", "")
            self._open_img_alt = ""
            self._open_has_img = False
        style = a.get("style")
        if style and "background" in style.lower():
            for match in _BG_URL.finditer(style):
                if match.group(2):
                    self.images.append((match.group(2), None))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIP_TAGS:  # <svg/> ou <template/> auto-fermé : pas de contenu à ignorer
            return
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP_TAGS:
            self._skip = max(0, self._skip - 1)
        elif tag == "a":
            self._finish_link()

    def _finish_link(self) -> None:
        if self._open_link is not None and self._open_href is not None:
            link_text = " ".join(" ".join(self._open_link).split())
            self.links.append((self._open_href, link_text))
            if link_text:
                self._nav_texts.add(_fold(link_text))
            else:
                self._insert_label(self._open_href)
        self._open_link = None
        self._open_href = None

    def _insert_label(self, href: str) -> None:
        """Lien sans texte visible : son nom (aria-label, sinon alt de la 1re image) entre dans le texte."""
        if self._skip:
            return
        # Carte produit seulement : lien interne qui contient une image (jamais une icône de réseau social, un bouton
        # « Panier » ou « Menu », un lien mailto:/tel:/#). Le jumeau sans image d'une carte est couvert par le premier.
        target = href.strip().lower()
        if target.startswith(("mailto:", "tel:", "sms:", "#", "javascript:")):
            return
        host = urlsplit(urljoin(self._base_url, href)).hostname or ""
        if _strip_www(host) != _strip_www(urlsplit(self._base_url).hostname or ""):
            return
        if not self._open_has_img:
            return
        label = " ".join((self._open_aria.strip() or self._open_img_alt.strip()).split())
        folded = _fold(label)
        if (not label or len(label) > _MAX_LABEL or folded in _GENERIC_LABELS or folded in self._nav_texts
                or any(w in _UI_LABEL_WORDS for w in re.split(r"[^a-z0-9]+", folded))):
            return
        if self._last_label == (href, len(self.text_parts)):
            return  # lien jumeau consécutif (même href, rien entre les deux) : le nom n'est écrit qu'une fois
        self.text_parts.append(label)
        self._last_label = (href, len(self.text_parts))

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        self.text_parts.append(data)
        if self._open_link is not None:
            self._open_link.append(data)

    def close(self) -> None:
        super().close()
        self._finish_link()


@dataclass(slots=True)
class ParsedPage:
    url: str
    text: str
    images: list[ImageRef] = field(default_factory=list)
    links: list[LinkRef] = field(default_factory=list)


def _absolute(base: str, raw: str) -> str | None:
    raw = raw.strip()
    if not raw or raw.startswith(("data:", "javascript:", "mailto:", "tel:", "#", "blob:")):
        return None
    try:
        absolute = urldefrag(urljoin(base, raw))[0]
    except ValueError:
        return None
    return absolute if urlsplit(absolute).scheme in ("http", "https") else None


def parse_page(html: str, base_url: str) -> ParsedPage:
    parser = _PageParser(base_url)
    try:
        parser.feed(html)
        parser.close()
    except Exception:  # noqa: BLE001 - html.parser peut lever sur du HTML très cassé
        logger.warning("HTML illisible pour %s", base_url)
    images: list[ImageRef] = []
    for raw_url, alt in parser.images:
        url = _absolute(base_url, raw_url)
        if url:
            images.append(ImageRef(url=url, alt=" ".join(alt.split()) if alt and alt.strip() else None))
    links: list[LinkRef] = []
    for href, text in parser.links:
        url = _absolute(base_url, href)
        if url:
            links.append(LinkRef(url=url, text=text))
    text = " ".join(" ".join(parser.text_parts).split())
    return ParsedPage(url=base_url, text=text, images=images, links=links)


# -----------------------------------------------------------------------------
# Filtres d'images et choix des pages
# -----------------------------------------------------------------------------

_BAD_EXTENSIONS = (".svg", ".gif", ".ico")
_BAD_NAME_WORDS = ("logo", "icon", "favicon", "sprite", "avatar", "pixel", "placeholder", "badge", "flag",
                   "payment", "visa", "mastercard", "paypal")
_TRACKING = ("facebook.com/tr", "google-analytics", "googletagmanager", "doubleclick", "googleadservices",
             "analytics.", "stats.wp.com", "pixel.wp.com", "hotjar", "matomo")


def is_candidate_image_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    path = parts.path.lower()
    if path.endswith(_BAD_EXTENSIONS):
        return False
    hostpath = f"{parts.hostname}{parts.path}".lower()
    if any(marker in hostpath for marker in _TRACKING):
        return False
    name = path.rsplit("/", 1)[-1]
    return not any(word in name for word in _BAD_NAME_WORDS)


def collect_image_candidates(pages: list[ParsedPage]) -> list[ImageRef]:
    """Images filtrées et dédoublonnées par URL (ordre d'apparition ; alt non vide conservé)."""
    seen: dict[str, ImageRef] = {}
    for page in pages:
        for ref in page.images:
            if not is_candidate_image_url(ref.url):
                continue
            existing = seen.get(ref.url)
            if existing is None:
                seen[ref.url] = ImageRef(url=ref.url, alt=ref.alt)
            elif not existing.alt and ref.alt:
                existing.alt = ref.alt
    return list(seen.values())


_PAGE_KEYWORDS = ("menu", "carte", "produit", "boutique", "galerie", "gallery", "photo", "tarif", "prestation",
                  "service", "creation", "realisation", "collection", "shop", "catalogue", "nos-")
_EXCLUDED_PREFIXES = ("mention", "legal", "cgv", "cgu", "contact", "panier", "compte", "account", "login", "blog",
                      "logout", "signin", "register", "inscription", "connexion", "checkout",
                      "wishlist", "favoris")
_ORDER_SEGMENTS = frozenset({"commande", "commandes", "ma-commande", "mes-commandes", "passer-commande",
                             "valider-commande", "order", "orders"})


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def score_link(url: str, text: str) -> int:
    """Score de pertinence d'un lien interne ; 0 = ignoré."""
    parts = urlsplit(url)
    haystack = _fold(f"{parts.path} {parts.query} {text}")
    if parts.path.lower().endswith(".pdf"):
        return 0
    if any(segment in _ORDER_SEGMENTS for segment in _fold(parts.path).strip("/").split("/")):
        return 0
    tokens = [t for t in re.split(r"[^a-z0-9]+", haystack) if t]
    for token in tokens:
        if token.startswith(_EXCLUDED_PREFIXES) or token in ("cart", "carts", "sign", "signup"):
            return 0
    return sum(1 for keyword in _PAGE_KEYWORDS if keyword in haystack)


def choose_internal_pages(home: ParsedPage, limit: int = MAX_INTERNAL_PAGES) -> list[str]:
    home_host = _strip_www(urlsplit(home.url).hostname or "")
    home_key = urlsplit(home.url)._replace(fragment="").geturl().rstrip("/")
    best: dict[str, int] = {}
    order: list[str] = []
    for link in home.links:
        parts = urlsplit(link.url)
        if _strip_www(parts.hostname or "") != home_host:
            continue
        key = link.url.rstrip("/")
        if key == home_key:
            continue
        score = score_link(link.url, link.text)
        if score <= 0:
            continue
        if key not in best:
            order.append(link.url)
        best[key] = max(best.get(key, 0), score)
    ranked = sorted(order, key=lambda u: -best[u.rstrip("/")])  # tri stable : ordre d'origine à égalité
    return ranked[:limit]


# -----------------------------------------------------------------------------
# Exploration
# -----------------------------------------------------------------------------


@dataclass(slots=True)
class SiteCrawl:
    pages: list[ParsedPage] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


class RobotsCache:
    def __init__(self, fetcher: WebFetcher) -> None:
        self._fetcher = fetcher
        self._parsers: dict[str, RobotFileParser | None] = {}

    async def allowed(self, url: str) -> bool:
        parts = urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        if origin not in self._parsers:
            parser: RobotFileParser | None = RobotFileParser()
            try:
                fetched = await self._fetcher.get(f"{origin}/robots.txt", "robots")
                assert parser is not None
                parser.parse(decode_html(fetched.content).splitlines())
            except (WebFetchError, UnicodeError):
                parser = None  # robots.txt inaccessible = autorisé
            self._parsers[origin] = parser
        parser = self._parsers[origin]
        return True if parser is None else parser.can_fetch(robots_agent(), url)


def find_booking_url(pages: list[ParsedPage]) -> str | None:
    """Premier lien de réservation partenaire (Planity, Doctolib…) rencontré dans les pages lues, nettoyé."""
    for page in pages:
        for link in page.links:
            cleaned = booking_url(link.url)
            if cleaned:
                return cleaned
    return None


async def _read_page(fetcher: WebFetcher, robots: RobotsCache, url: str) -> ParsedPage:
    if not await robots.allowed(url):
        raise WebFetchError(f"Interdit par robots.txt : {url[:100]}")
    fetched = await fetcher.get(url, "html")
    return parse_page(decode_html(fetched.content), fetched.url)


async def crawl_site(fetcher: WebFetcher, start_url: str, crawl: SiteCrawl | None = None) -> SiteCrawl:
    """Accueil + jusqu'à 4 pages internes pertinentes. Les erreurs réseau sont consignées, pas levées.

    ``crawl`` peut être fourni par l'appelant : il est rempli au fil de l'eau (résultat partiel si délai dépassé).
    """
    crawl = crawl if crawl is not None else SiteCrawl()
    robots = RobotsCache(fetcher)
    try:
        home = await _read_page(fetcher, robots, start_url)
    except WebFetchError as exc:
        crawl.errors.append(f"Accueil illisible : {exc}")
        return crawl
    crawl.pages.append(home)
    for url in choose_internal_pages(home):
        try:
            crawl.pages.append(await _read_page(fetcher, robots, url))
        except WebFetchError as exc:
            crawl.errors.append(f"Page ignorée : {exc}")
    return crawl
