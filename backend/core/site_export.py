"""Export « Zéro Otage » : archive .zip du site d'un commerce (textes, données, photos du site, devis pour le QG).

Module pur : les lectures (photos) sont injectées. Aucune écriture, aucun appel IA, aucun secret journalisé."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import re
import zipfile
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Final, Protocol

from core.config import get_settings
from core.layout import PARIS
from core.media_guard import image_urls, site_media_prefix

MAX_EXPORT_PHOTOS: Final = 60
MAX_EXPORT_BYTES: Final = 50 * 1024 * 1024
QUOTE_COLUMNS: Final = ("id", "created_at", "name", "phone", "email", "service", "message", "status", "handled_at")

_PATH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_NAME_RE = re.compile(r"[^a-z0-9._-]+")
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")
_PHONE_RE = re.compile(r"^\+?[0-9 .()-]+$")  # « +33 6… » reste lisible : un numéro n'est jamais une formule
PHOTO_DOWNLOADS_IN_PARALLEL: Final = 8
# Un seul export à la fois (mémoire bornée à ~ une archive de 50 Mo).
EXPORT_LOCK = asyncio.Lock()


class SiteExportError(Exception):
    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def export_filename(slug: str, now: datetime) -> str:
    return f"{slug}-site-{now.astimezone(PARIS):%Y-%m-%d}.zip"


def _bucket_path(url: str, prefix: str) -> str | None:
    """Chemin dans le bucket, ou None si l'URL n'est pas une photo `site-media` sûre."""
    if not url.startswith(prefix):
        return None
    path = url[len(prefix):]
    if not path or ".." in path or "\\" in path or path.startswith("/") or not _PATH_RE.fullmatch(path):
        return None
    return path


def _safe_name(path: str) -> str:
    base = path.rsplit("/", 1)[-1].lower()
    stem = base.rsplit(".", 1)[0] if "." in base else base
    stem = _NAME_RE.sub("-", stem).strip("-.") or "photo"
    return stem[:60]


def _csv_cell(value: Any) -> str:
    text = "" if value is None else str(value)
    if _PHONE_RE.fullmatch(text):
        return text
    return "'" + text if text.startswith(_FORMULA_START) else text


def _quotes_csv(quotes: list[dict[str, Any]]) -> bytes:
    out = io.StringIO()
    writer = csv.writer(out, delimiter=";", lineterminator="\r\n")
    writer.writerow(QUOTE_COLUMNS)
    for row in quotes:
        writer.writerow([_csv_cell(row.get(col)) for col in QUOTE_COLUMNS])
    return b"\xef\xbb\xbf" + out.getvalue().encode("utf-8")


def _s(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _first(node: Any, *keys: str) -> Any:
    if isinstance(node, dict):
        for key in keys:
            if key in node:
                return node[key]
    return None


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _contenu(name: str, config: dict[str, Any]) -> str:
    """Textes lisibles ; tolérant : un champ absent ou de forme inattendue est sauté."""
    lines: list[str] = [name, "=" * max(len(name), 3), ""]

    def section(title: str, body: list[str]) -> None:
        if body:
            lines.extend([title.upper(), *body, ""])

    hero = _first(config, "hero")
    section("Accueil", [t for t in (_s(_first(hero, "headline")), _s(_first(hero, "subheadline"))) if t])
    about = _first(config, "about", "aPropos")
    about_text = _s(about) or _s(_first(about, "text", "body"))
    section("À propos", [about_text] if about_text else [])

    items: list[str] = []
    for item in _as_list(_first(config, "servicesOrMenu", "services_or_menu")):
        label = _s(_first(item, "name"))
        if not label:
            continue
        price = _s(_first(item, "price"))
        items.append(f"- {label}" + (f" : {price}" if price else ""))
        desc = _s(_first(item, "description"))
        if desc:
            items.append(f"  {desc}")
    section("Prestations", items)

    info = _first(config, "practicalInfo", "practical_info")
    practical = [f"- {h}" for h in (_s(x) for x in _as_list(_first(info, "hours"))) if h]
    address = _s(_first(info, "address"))
    if address:
        practical.append(f"Adresse : {address}")
    legal = _first(config, "legal")
    contact = _first(legal, "contact")
    phone = _s(_first(contact, "phone", "telephone")) if isinstance(contact, dict) else _s(contact)
    if phone:
        practical.append(f"Téléphone : {phone}")
    section("Horaires et contact", practical)

    faq = []
    for entry in _as_list(_first(config, "faq")):
        q, a = _s(_first(entry, "question")), _s(_first(entry, "answer"))
        if q and a:
            faq.extend([f"Q : {q}", f"R : {a}", ""])
    section("Questions fréquentes", faq[:-1] if faq else [])

    proof = _first(config, "socialProof", "social_proof")
    reviews = []
    for review in _as_list(_first(proof, "featuredReviews", "featured_reviews")):
        author, text = _s(_first(review, "author")), _s(_first(review, "text"))
        if text:
            reviews.append(f"- {author or 'Anonyme'} : {text}")
    section("Avis cités", reviews)

    mentions = []
    if isinstance(legal, dict):
        for label, keys in (("Raison sociale", ("companyName", "company_name")), ("SIRET", ("siret",)),
                            ("Adresse", ("address",)),
                            ("Directeur de la publication", ("publicationDirector", "publication_director"))):
            text = _s(_first(legal, *keys))
            if text:
                mentions.append(f"{label} : {text}")
        if isinstance(contact, dict):
            mentions.extend(f"Contact ({k}) : {v}" for k, v in contact.items() if _s(v))
        elif _s(contact):
            mentions.append(f"Contact : {_s(contact)}")
    section("Mentions légales", mentions)
    return "\n".join(lines).rstrip() + "\n"


async def build_site_zip(
    *,
    business: dict[str, Any],
    site_config: dict[str, Any] | None,
    fetch_photo: Callable[[str], Awaitable[bytes]],
    quotes: list[dict[str, Any]] | None,
    now: datetime,
) -> bytes:
    if not site_config:
        raise SiteExportError("Rien à exporter : données du site déjà supprimées.", 409)
    slug = str(business.get("slug") or "site")
    name = str(business.get("name") or slug)
    root = f"{slug}-site"

    prefix = site_media_prefix()
    paths: list[str] = []
    ignored = 0
    for url in sorted(image_urls(site_config)):  # ordre stable
        path = _bucket_path(url, prefix)
        if path is None:
            ignored += 1
        elif path not in paths:
            paths.append(path)
    if len(paths) > MAX_EXPORT_PHOTOS:
        raise SiteExportError("Export trop volumineux.")

    gate = asyncio.Semaphore(PHOTO_DOWNLOADS_IN_PARALLEL)

    async def download(path: str) -> bytes:
        async with gate:
            return await fetch_photo(path)

    try:
        contents = await asyncio.gather(*(download(path) for path in paths))
    except Exception:  # noqa: BLE001 - ni chemin ni détail dans l'erreur
        raise SiteExportError("Photos illisibles, réessayez plus tard.") from None
    if sum(len(data) for data in contents) > MAX_EXPORT_BYTES:
        raise SiteExportError("Export trop volumineux.")
    photos = [(f"photos/{index:02d}-{_safe_name(path)}.webp", data)
              for index, (path, data) in enumerate(zip(paths, contents, strict=True), start=1)]

    brand = get_settings().brand_name
    stamp = now.astimezone(PARIS)
    files = ["LISEZMOI.txt", "contenu.txt", "donnees-du-site.json"]
    if photos:
        files.append("photos/ (images du site)")
    if quotes is not None:
        files.append("demandes-de-devis.csv")
    readme = [
        f"Export du site de {name}", f"Date d'export : {stamp:%d/%m/%Y %H:%M} (heure de Paris)", "",
        "Fichiers de cette archive :", *[f"- {f}" for f in files], "",
        "Votre domaine et vos données vous appartiennent : ces fichiers peuvent être repris par tout autre prestataire.",
    ]
    if ignored:
        readme += ["", f"{ignored} image(s) de remplacement externe(s) non incluse(s) (elles n'appartiennent pas à votre site)."]
    readme += ["", f"Export généré par {brand}."]

    header = {
        "exportedAt": stamp.isoformat(),
        "business": {"name": name, "slug": slug, "customDomain": business.get("custom_domain")},
        "siteConfig": site_config,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{root}/LISEZMOI.txt", "\n".join(readme) + "\n")
        zf.writestr(f"{root}/contenu.txt", _contenu(name, site_config))
        zf.writestr(f"{root}/donnees-du-site.json", json.dumps(header, ensure_ascii=False, indent=2))
        for arcname, data in photos:
            zf.writestr(f"{root}/{arcname}", data)
        if quotes is not None:
            zf.writestr(f"{root}/demandes-de-devis.csv", _quotes_csv(quotes))
    return buf.getvalue()


class ExportSource(Protocol):
    """Lectures de l'export (injectables en test). Aucune écriture."""

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        """``{id, name, slug, custom_domain, site_config}`` ou None."""
        ...

    async def list_quotes(self, business_id: str) -> list[dict[str, Any]]: ...
    async def fetch_photo(self, path: str) -> bytes: ...


class SupabaseExportSource:
    PAGE = 500

    def __init__(self, db: Any) -> None:
        self._db = db

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        data = (await self._db.table("businesses").select("id, name, slug, custom_domain, site_config")
                .eq("slug", slug).limit(1).execute()).data
        return data[0] if data else None

    async def list_quotes(self, business_id: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        start = 0
        while True:
            batch = (await self._db.table("quote_requests").select(", ".join(QUOTE_COLUMNS))
                     .eq("business_id", business_id).order("created_at").order("id")
                     .range(start, start + self.PAGE - 1).execute()).data or []
            rows.extend(batch)
            if len(batch) < self.PAGE:
                return rows
            start += self.PAGE

    async def fetch_photo(self, path: str) -> bytes:
        return bytes(await self._db.storage.from_(get_settings().site_media_bucket).download(path))
