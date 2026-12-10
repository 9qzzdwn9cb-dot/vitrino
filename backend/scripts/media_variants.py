"""Génère les variantes -800 / -400 des photos déjà stockées dans le bucket public site-media.

Simulation par défaut (liste ce qui manque) ; ``--apply`` télécharge chaque original, fabrique les variantes
et les envoie. Aucune modification de ``site_config`` : les URLs hors bucket sont seulement listées.

Usage : ``python -m scripts.media_variants [--apply]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import io
import logging
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import httpx
from PIL import Image
from supabase import AsyncClient

from agents.site_media import (
    MAX_DIMENSION,
    VARIANT_WIDTHS,
    MediaStore,
    SupabaseMediaStore,
    make_variants,
    variant_path,
)
from core.config import get_settings
from core.database import get_supabase

logger = logging.getLogger("vitro.media_variants")

PAGE = 1000
HTTP_TIMEOUT_S = 15.0
MAX_DOWNLOAD_BYTES = 10_000_000
URL_RE = re.compile(r"https?://[^\s\"'<>)\]]+", re.IGNORECASE)
VARIANT_SUFFIX_RE = re.compile(r"-\d+\.webp$", re.IGNORECASE)


class MediaVariantsError(RuntimeError):
    """Échec de lecture ou de traitement."""


# Champs de site_config qui contiennent une photo (hero.heroImage, gallery[].url, image d'une prestation…).
# Les autres liens (carte Google Maps, réservation) ne sont jamais des images.
IMAGE_KEY_RE = re.compile(r"image|photo|^url$", re.IGNORECASE)


def extract_image_urls(value: Any, key: str = "") -> set[str]:
    """URLs http(s) d'un JSON (récursif) rangées sous un champ d'image, quelle que soit leur extension."""
    found: set[str] = set()
    if isinstance(value, str):
        if IMAGE_KEY_RE.search(key):
            for match in URL_RE.findall(value):
                found.add(match.rstrip(".,;"))
    elif isinstance(value, dict):
        for k, item in value.items():
            found |= extract_image_urls(item, str(k))
    elif isinstance(value, list):
        for item in value:
            found |= extract_image_urls(item, key)
    return found


def bucket_prefix() -> str:
    settings = get_settings()
    return f"{str(settings.supabase_url).rstrip('/')}/storage/v1/object/public/{settings.site_media_bucket}/"


def classify(urls: set[str], prefix: str) -> tuple[list[str], list[str], list[str]]:
    """(originaux du bucket à traiter, variantes du bucket ignorées, externes images). Triés."""
    originals: list[str] = []
    variants: list[str] = []
    external: list[str] = []
    for url in sorted(urls):
        if url.startswith(prefix):
            if not url.lower().endswith(".webp"):
                continue
            (variants if VARIANT_SUFFIX_RE.search(url) else originals).append(url)
        else:
            external.append(url)
    return originals, variants, external


def path_of(url: str, prefix: str) -> str:
    return url[len(prefix):]


@dataclass(slots=True)
class Report:
    businesses: int = 0
    originals: int = 0
    complete: int = 0
    missing: list[str] = field(default_factory=list)  # originaux dont il manque au moins une variante
    generated: int = 0
    failed: list[str] = field(default_factory=list)
    external: dict[str, set[str]] = field(default_factory=dict)  # slug -> hôtes


async def fetch_businesses(db: AsyncClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    start = 0
    while True:
        batch = (
            await db.table("businesses").select("id,slug,site_config").not_.is_("site_config", "null")
            .order("id").range(start, start + PAGE - 1).execute()
        ).data
        out.extend(batch)
        if len(batch) < PAGE:
            return out
        start += PAGE


async def exists(http: httpx.AsyncClient, url: str) -> bool:
    try:
        response = await http.head(url, timeout=HTTP_TIMEOUT_S)
    except httpx.HTTPError as exc:
        raise MediaVariantsError(f"HEAD impossible ({type(exc).__name__})") from exc
    return response.status_code == 200


async def download(http: httpx.AsyncClient, url: str) -> bytes:
    try:
        async with http.stream("GET", url, timeout=HTTP_TIMEOUT_S) as response:
            response.raise_for_status()
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > MAX_DOWNLOAD_BYTES:
                    raise MediaVariantsError("original trop volumineux")
            return bytes(data)
    except httpx.HTTPError as exc:
        raise MediaVariantsError(f"téléchargement impossible ({type(exc).__name__})") from exc


def build_variants(data: bytes) -> dict[int, bytes]:
    try:
        with Image.open(io.BytesIO(data), formats=["WEBP"]) as opened:
            opened.load()
            if max(opened.size) > MAX_DIMENSION * 2:
                raise MediaVariantsError("original anormalement grand")
            return make_variants(opened.convert("RGB"))
    except (OSError, ValueError, SyntaxError) as exc:
        raise MediaVariantsError(f"image illisible ({type(exc).__name__})") from exc


async def missing_widths(http: httpx.AsyncClient, url: str, widths: tuple[int, ...]) -> list[int]:
    missing: list[int] = []
    for width in widths:
        if not await exists(http, variant_path(url, width)):
            missing.append(width)
    return missing


async def run(
    rows: list[dict[str, Any]], http: httpx.AsyncClient, store: MediaStore | None, prefix: str, *, apply: bool
) -> Report:
    """``store`` n'est utilisé qu'avec ``apply`` ; sans lui, aucune écriture n'est possible."""
    report = Report(businesses=len(rows))
    seen: set[str] = set()
    for row in rows:
        originals, _variants, external = classify(extract_image_urls(row.get("site_config") or {}), prefix)
        for url in external:
            report.external.setdefault(str(row.get("slug")), set()).add(urlsplit(url).hostname or "?")
        for url in originals:
            if url in seen:
                continue
            seen.add(url)
            report.originals += 1
            try:
                gaps = await missing_widths(http, url, VARIANT_WIDTHS)
                if not gaps:
                    report.complete += 1
                    continue
                report.missing.append(url)
                if not apply or store is None:
                    continue
                variants = build_variants(await download(http, url))
                path = path_of(url, prefix)
                for width in gaps:
                    await store.put(variant_path(path, width), variants[width], "image/webp")
                report.generated += 1
            except Exception as exc:  # noqa: BLE001 — une image en échec ne bloque pas les autres
                report.failed.append(f"{url} ({exc})")
    return report


def print_report(report: Report, *, apply: bool) -> None:
    print(f"{report.businesses} fiche(s) avec site_config, {report.originals} image(s) du bucket")
    print(f"  variantes complètes : {report.complete}")
    label = "traitée(s)" if apply else "à générer (simulation, ajoutez --apply)"
    print(f"  incomplètes : {len(report.missing)} -> {report.generated if apply else len(report.missing)} {label}")
    for url in report.missing[:50]:
        print(f"    - {url}")
    if report.failed:
        print(f"  ÉCHECS : {len(report.failed)}")
        for item in report.failed:
            print(f"    ! {item}")
    total_ext = sum(len(hosts) for hosts in report.external.values())
    print(f"images externes à remplacer : {len(report.external)} fiche(s), {total_ext} hôte(s)")
    for slug in sorted(report.external):
        for host in sorted(report.external[slug]):
            print(f"  {slug} -> {host}")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    parser = argparse.ArgumentParser(description="Variantes -800 / -400 des photos du bucket site-media.")
    parser.add_argument("--apply", action="store_true", help="écrit les variantes (sinon : simulation)")
    args = parser.parse_args()

    async def go() -> Report:
        db = await get_supabase()
        rows = await fetch_businesses(db)
        async with httpx.AsyncClient(follow_redirects=True) as http:
            store = SupabaseMediaStore(db) if args.apply else None
            return await run(rows, http, store, bucket_prefix(), apply=args.apply)

    try:
        report = asyncio.run(go())
    except MediaVariantsError as exc:
        raise SystemExit(f"ERREUR : {exc}") from exc
    print_report(report, apply=args.apply)


if __name__ == "__main__":
    main()
