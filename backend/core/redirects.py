"""Redirections 301 de l'ancien site vers le nouveau (``site_config.redirects``).

Fonctions pures, sans réseau : normalisation d'un ancien chemin, choix de la destination par mots-clés (chemin puis
titre de page), construction du dictionnaire final. Une ancre n'est choisie que si la section existe dans le site.
Contrat identique côté site-template (zod) : voir ``schemas.site_config`` (``is_valid_redirect_*``).
"""

from __future__ import annotations

import re
import unicodedata
import xml.etree.ElementTree as ET
from collections.abc import Iterable
from typing import Final
from urllib.parse import unquote, urlsplit

from integrations.website import MAX_SITEMAP_BYTES
from schemas.site_config import MAX_REDIRECTS, is_valid_redirect_source

MAX_OLD_PAGES: Final = 300
_STATIC_EXTENSIONS: Final = (
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".ico", ".css", ".js", ".xml", ".json", ".txt", ".woff", ".woff2",
)

# Ancre -> type de section du site_config qui doit exister.
ANCHOR_SECTIONS: Final[dict[str, str]] = {
    "/#services": "catalog",
    "/#infos": "practical_info",
    "/#photos": "gallery",
    "/#avis": "testimonials",
    "/#faq": "faq",
    "/#devis": "quote_request",
}

# (destination, mots-clés). Un mot court doit être le mot entier (pluriel simple admis) ; un mot long est un préfixe.
_SHORT: Final = frozenset(
    {"plan", "avis", "faq", "prix", "menu", "soin", "carte", "coupe", "devis", "legal", "legale", "legales"}
)
# Faux positifs : plan du site, sitemap, carte cadeau ne désignent pas les infos pratiques ni le catalogue.
_FALSE_POSITIVES: Final = re.compile(r" (?:plan (?:du|de) site|sitemap|cartes? cadeaux?) ")
_RULES: Final[tuple[tuple[str, tuple[str, ...]], ...]] = (
    ("/mentions-legales", ("mentions", "legal", "legale", "legales")),
    ("/#services", ("tarif", "prix", "carte", "menu", "prestation", "service", "produit", "soin", "coupe")),
    ("/#infos", ("contact", "acces", "plan", "horaire", "adresse", "venir")),
    ("/#photos", ("galerie", "photo", "realisation", "portfolio")),
    ("/#avis", ("avis", "temoignage", "livre d or")),
    ("/#faq", ("faq", "question")),
    ("/#devis", ("devis",)),
)


def fold(value: str) -> str:
    """Minuscules, accents repliés, tout ce qui n'est pas alphanumérique devient un espace (bornes de mots)."""
    decomposed = unicodedata.normalize("NFKD", value.lower())
    plain = "".join(c for c in decomposed if not unicodedata.combining(c))
    return " " + " ".join(re.sub(r"[^a-z0-9]+", " ", plain).split()) + " "


def _matches(folded: str, keyword: str) -> bool:
    if keyword in _SHORT:
        return re.search(rf" {keyword}s? ", folded) is not None
    return f" {keyword}" in folded


def normalize_old_path(url_or_path: str) -> str | None:
    """Chemin seul, décodé, en minuscules, sans ``/`` final. None si accueil, invalide ou réservé."""
    value = url_or_path.strip()
    if not value or len(value) > 2048:
        return None
    if any(unicodedata.category(c) == "Cc" for c in value):  # urlsplit retirerait tabulations et retours en silence
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    path = unquote(parts.path)
    if "\ufffd" in path:  # octets invalides après décodage
        return None
    path = unicodedata.normalize("NFC", path)
    if not path.startswith("/"):
        return None
    path = path.lower().rstrip("/")
    if path == "":
        return None
    return path if is_valid_redirect_source(path) else None


def redirect_target(path: str, title: str | None) -> str:
    """Destination d'après des mots-clés : le chemin d'abord, puis le titre de la page ; sinon l'accueil."""
    for text in (path, title or ""):
        folded = _FALSE_POSITIVES.sub(" ", fold(text))
        for target, keywords in _RULES:
            if any(_matches(folded, kw) for kw in keywords):
                return target
    return "/"


def _host(value: str) -> str:
    host = (value if "//" in value else f"//{value}")
    name = (urlsplit(host).hostname or "").lower().rstrip(".")
    return name[4:] if name.startswith("www.") else name


def build_redirects(
    old_urls_with_titles: Iterable[tuple[str, str | None]],
    site_config_sections: Iterable[str],
    old_site_host: str | None,
) -> dict[str, str]:
    """Redirections {ancien chemin: destination}. Garde le même hôte que l'ancien site (www ignoré) : un chemin seul
    est accepté tel quel. Ancre absente du site -> accueil. Dédoublonné, 200 au plus, accueil exclu."""
    available = set(site_config_sections)
    expected = _host(old_site_host) if old_site_host else ""
    out: dict[str, str] = {}
    for url, title in old_urls_with_titles:
        if len(out) >= MAX_REDIRECTS:
            break
        if "//" in url and (not expected or _host(url) != expected):
            continue
        path = normalize_old_path(url)
        if path is None or path in out:
            continue
        target = redirect_target(path, title)
        needed = ANCHOR_SECTIONS.get(target)
        if needed is not None and needed not in available:
            target = "/"
        out[path] = target
    return out


def is_old_page_path(path: str) -> bool:
    return not path.endswith(_STATIC_EXTENSIONS)


def parse_sitemap_locs(content: bytes) -> list[str]:
    """URLs ``<loc>`` d'un sitemap simple. Refuse DTD/entités ; index de sitemaps et XML invalide : liste vide."""
    if len(content) > MAX_SITEMAP_BYTES:
        return []
    head = content.lower()
    if b"<!doctype" in head or b"<!entity" in head:
        return []
    try:
        root = ET.fromstring(content)
    except ET.ParseError:
        return []
    if root.tag.rsplit("}", 1)[-1] != "urlset":
        return []
    locs: list[str] = []
    for element in root.iter():
        if element.tag.rsplit("}", 1)[-1] == "loc" and element.text and element.text.strip():
            locs.append(element.text.strip())
    return locs[:MAX_OLD_PAGES]
