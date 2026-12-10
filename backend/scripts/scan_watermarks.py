"""Détecte les photos avec filigrane ou signature déjà présentes sur les sites (``site_config``) et les retire.

Simulation par défaut : le script lit les commerces ayant un ``site_config``, télécharge la vignette (variante 800 px
si elle existe dans ``site-media``, sinon l'image) de chaque photo utilisée, la fait évaluer par le même schéma de
vision que le Copywriter (``settings.gemini_model``) puis affiche les photos signalées (slug + chemin).
Le coût est annoncé AVANT l'appel (nombre d'images, nombre d'appels) ; ``--limit`` (200 par défaut) plafonne les images.

``--apply`` retire chaque photo signalée du ``site_config`` : galerie -> retirée (sections invalidées retirées par
``reconcile_sections``) ; photo principale -> autre photo ``site-media`` non signalée du même site, sinon image de
secours du Copywriter ; photo de carte -> autre photo non signalée, sinon sans photo. Le résultat est validé
(``SiteConfig``), passe le garde-fou ``assert_site_media_only``, est écrit, archivé (``site_config_versions``) puis le site
est revalidé.

Usage : ``python -m scripts.scan_watermarks [--limit N] [--apply]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import io
import logging
from dataclasses import dataclass, field
from typing import Any

import httpx
from PIL import Image
from supabase import AsyncClient

from agents.concierge import SupabaseConciergeRepository, config_hash
from agents.copywriter import DEFAULT_HERO_IMAGE, FALLBACK_HERO_IMAGES, FALLBACK_URLS, revalidate_site
from agents.site_media import (
    MAX_VISION_IMAGES,
    THUMB_QUALITY,
    THUMB_SIZE,
    VISION_JSON_SCHEMA,
    VISION_SYSTEM,
    parse_ratings,
    variant_path,
)
from core.layout import reconcile_sections
from core.llm import LlmClient, get_llm
from core.locks import business_lock
from core.media_guard import assert_site_media_only, image_urls, site_media_prefix
from schemas.raw_business import RawBusiness
from schemas.site_config import SiteConfig

logger = logging.getLogger("vitro.scan_watermarks")

PAGE = 1000
SCANNED_STATUSES = ("GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE")
DEFAULT_LIMIT = 200
DOWNLOAD_TIMEOUT_S = 20.0
DOWNLOAD_CONCURRENCY = 4
EXIT_FAILURE = 1
VERSION_NOTE = "Retrait automatique de photo(s) avec filigrane ou signature (scan)"


class ScanError(RuntimeError):
    """Échec du scan (lecture, vision)."""


# -----------------------------------------------------------------------------
# Logique pure
# -----------------------------------------------------------------------------


def media_urls_in_config(config: dict[str, Any], prefix: str) -> list[str]:
    """URLs ``site-media`` utilisées par le site, ordre d'apparition (hero, cartes, galerie), sans doublon."""
    ordered: list[str] = []
    hero = config.get("hero") or {}
    candidates: list[Any] = [hero.get("heroImage")]
    candidates += [s.get("image") for s in config.get("servicesOrMenu") or [] if isinstance(s, dict)]
    candidates += [g.get("url") for g in config.get("gallery") or [] if isinstance(g, dict)]
    for url in candidates:
        if isinstance(url, str) and url.startswith(prefix) and url not in ordered:
            ordered.append(url)
    return ordered


def fallback_image(niche: str | None) -> str:
    return FALLBACK_HERO_IMAGES.get((niche or "").lower(), DEFAULT_HERO_IMAGE)


def replace_flagged(
    config: dict[str, Any], flagged: set[str], prefix: str, niche: str | None = None,
    evaluated: set[str] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Retire les photos ``flagged`` d'un site_config (dict camelCase). Fonction pure : renvoie (copie, notes).

    Remplaçant : première autre photo ``site-media`` du site réellement évaluée (``evaluated``, si fourni) et non
    signalée (et pas déjà celle de la même zone),
    sinon image de secours (photo principale) ou aucune photo (carte)."""
    out = copy.deepcopy(config)
    notes: list[str] = []
    if not flagged:
        return out, notes
    safe = [
        u for u in media_urls_in_config(config, prefix)
        if u not in flagged and (evaluated is None or u in evaluated)
    ]

    hero = out.get("hero")
    if isinstance(hero, dict) and hero.get("heroImage") in flagged:
        hero["heroImage"] = safe[0] if safe else fallback_image(niche)
        hero["heroImageAlt"] = None  # le texte alternatif décrivait l'ancienne photo
        notes.append("photo principale remplacée" + ("" if safe else " par l'image de secours"))

    for service in out.get("servicesOrMenu") or []:
        if isinstance(service, dict) and service.get("image") in flagged:
            replacement = next((u for u in safe if u != hero.get("heroImage")), None) if isinstance(hero, dict) else None
            service["image"] = replacement  # None : la carte s'affiche sans photo
            notes.append("photo de carte remplacée" if replacement else "photo de carte retirée")

    gallery = out.get("gallery")
    if isinstance(gallery, list):
        kept = [g for g in gallery if not (isinstance(g, dict) and g.get("url") in flagged)]
        if len(kept) != len(gallery):
            notes.append(f"{len(gallery) - len(kept)} photo(s) retirée(s) de la galerie")
            out["gallery"] = kept

    out, reconcile_notes = reconcile_sections(out)
    return out, [*notes, *reconcile_notes]


def batches(items: list[str], size: int = MAX_VISION_IMAGES) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def to_vision_jpeg(data: bytes) -> bytes:
    """Vignette JPEG (comme la notation du Copywriter) à partir d'une image WebP/JPEG/PNG du bucket."""
    with Image.open(io.BytesIO(data)) as opened:
        rgb = opened.convert("RGB")
    rgb.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    rgb.save(out, format="JPEG", quality=THUMB_QUALITY)
    return out.getvalue()


# -----------------------------------------------------------------------------
# Entrées/sorties
# -----------------------------------------------------------------------------


async def load_businesses(db: AsyncClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    start = 0
    while True:
        batch = (
            await db.table("businesses").select("id, slug, custom_domain, site_config, raw_data")
            .not_.is_("site_config", "null").in_("status", list(SCANNED_STATUSES)).order("id").range(start, start + PAGE - 1).execute()
        ).data
        out.extend(batch)
        if len(batch) < PAGE:
            return out
        start += PAGE


async def fetch_thumb(http: httpx.AsyncClient, url: str) -> bytes | None:
    """Variante 800 px si elle existe, sinon l'image d'origine. None si rien de lisible."""
    for candidate in (variant_path(url, 800), url):
        try:
            response = await http.get(candidate)
            if response.status_code == 200 and response.content:
                return await asyncio.to_thread(to_vision_jpeg, response.content)
        except (httpx.HTTPError, OSError, ValueError):
            continue
    return None


@dataclass(slots=True)
class RatingOutcome:
    flagged: set[str] = field(default_factory=set)
    evaluated: set[str] = field(default_factory=set)  # lues ET notées par la vision
    unreadable: int = 0
    unrated: int = 0  # lues mais absentes de la réponse de la vision


async def rate_urls(llm: LlmClient, http: httpx.AsyncClient, urls: list[str]) -> RatingOutcome:
    """Évalue les images par lots (vignettes) et renvoie les URLs signalées, évaluées, illisibles, non notées."""
    sem = asyncio.Semaphore(DOWNLOAD_CONCURRENCY)

    async def one(url: str) -> bytes | None:
        async with sem:
            return await fetch_thumb(http, url)

    out = RatingOutcome()
    for chunk in batches(urls):
        thumbs = await asyncio.gather(*(one(u) for u in chunk))
        readable = [(u, t) for u, t in zip(chunk, thumbs, strict=True) if t is not None]
        out.unreadable += len(chunk) - len(readable)
        if not readable:
            continue
        result = await llm.generate_json(
            system=VISION_SYSTEM,
            prompt=f"Évalue ces {len(readable)} images (ids 0 à {len(readable) - 1}, dans l'ordre).",
            json_schema=VISION_JSON_SCHEMA,
            max_output_tokens=2048,
            images=[t for _, t in readable],
        )
        ratings = parse_ratings(result.text, len(readable))
        for index, (url, _) in enumerate(readable):
            rating = ratings.get(index)
            if rating is None:
                out.unrated += 1
                continue
            out.evaluated.add(url)
            if rating.watermark:
                out.flagged.add(url)
    return out


def mark_suspect(raw_data: dict[str, Any], urls: set[str]) -> tuple[dict[str, Any], int]:
    """Pose ``watermark_suspect`` sur les photos de ``raw_data`` (matériel et uploads) dont l'URL est signalée."""
    out = copy.deepcopy(raw_data)
    count = 0
    lists: list[Any] = [(out.get("material") or {}).get("photos"), out.get("uploads")]
    for photos in lists:
        for photo in photos or []:
            if isinstance(photo, dict) and photo.get("url") in urls and not photo.get("watermark_suspect"):
                photo["watermark_suspect"] = True
                count += 1
    return out, count


@dataclass(slots=True)
class ScanResult:
    scanned: int = 0
    unreadable: int = 0
    unrated: int = 0
    skipped: int = 0
    flagged: dict[str, list[str]] = field(default_factory=dict)  # slug -> URLs signalées
    fixed: int = 0
    failed: int = 0


def path_of(url: str, prefix: str) -> str:
    return url[len(prefix):] if url.startswith(prefix) else url


async def scan(
    db: AsyncClient, llm: LlmClient, *, limit: int, apply: bool, http: httpx.AsyncClient | None = None
) -> ScanResult:
    prefix = site_media_prefix()
    businesses = await load_businesses(db)
    per_business: dict[str, tuple[dict[str, Any], list[str]]] = {}
    urls: list[str] = []
    for business in businesses:
        mine = media_urls_in_config(business["site_config"], prefix)
        if mine:
            per_business[business["slug"]] = (business, mine)
            urls.extend(mine)
    urls = list(dict.fromkeys(urls))[:limit]
    allowed = set(urls)
    print(f"{len(urls)} image(s) à évaluer (plafond --limit {limit}), soit {len(batches(urls))} appel(s) Gemini.")
    result = ScanResult(scanned=len(urls))
    if not urls:
        return result

    own_http = http is None
    client = http or httpx.AsyncClient(timeout=DOWNLOAD_TIMEOUT_S, follow_redirects=False)
    try:
        outcome = await rate_urls(llm, client, urls)
    finally:
        if own_http:
            await client.aclose()
    result.unreadable, result.unrated = outcome.unreadable, outcome.unrated
    if outcome.unrated:
        print(f"AVERTISSEMENT : {outcome.unrated} image(s) non évaluée(s) (absentes de la réponse de la vision).")

    evaluated_hash: dict[str, str] = {}
    repo = SupabaseConciergeRepository(db)
    for slug, (business, mine) in per_business.items():
        bad = {u for u in mine if u in outcome.flagged and u in allowed}
        if not bad:
            continue
        result.flagged[slug] = sorted(bad)
        if not apply:
            continue
        evaluated_hash[slug] = config_hash(business["site_config"])
        try:
            if await fix_business(repo, business, bad, outcome.evaluated, prefix, evaluated_hash[slug]):
                result.fixed += 1
            else:
                result.skipped += 1
        except Exception as exc:  # noqa: BLE001 - un site en échec ne bloque pas les autres
            result.failed += 1
            print(f"  ECHEC : {slug} ({type(exc).__name__}: {exc})")
    return result


async def fix_business(
    repo: Any, business: dict[str, Any], bad: set[str], evaluated: set[str], prefix: str, seen_hash: str
) -> bool:
    """Retire les photos signalées sous verrou, sur le site RELU. False : site ignoré (modifié entre-temps)."""
    slug = business["slug"]
    async with business_lock(business["id"]):
        fresh = await repo.get_business_by_id(business["id"])
        if fresh is None or not fresh.get("site_config"):
            print(f"  ignoré : {slug} (introuvable ou sans site)")
            return False
        config = fresh["site_config"]
        present = bad & set(media_urls_in_config(config, prefix))
        if config_hash(config) != seen_hash and present != bad:
            print(f"  ignoré : {slug} (site modifié depuis l'analyse, relancer le scan)")
            return False
        raw_data = fresh.get("raw_data")
        if present:
            niche = (raw_data or {}).get("niche")
            new_config, notes = replace_flagged(config, present, prefix, niche, evaluated)
            validated = SiteConfig.model_validate(new_config).model_dump(mode="json")
            assert_site_media_only(validated, FALLBACK_URLS | image_urls(config))
            await repo.write_site_config(business["id"], validated)
            try:
                await repo.insert_version(
                    {"business_id": business["id"], "site_config": validated, "source": "EDIT",
                     "note": VERSION_NOTE, "created_by": "scan_watermarks"}
                )
            except Exception:  # noqa: BLE001 - le site est déjà corrigé
                logger.warning("Version de %s non archivée", slug, exc_info=True)
            print(f"  corrigé : {slug} ({'; '.join(notes)})")
        if raw_data:  # le matériel stocké ne doit plus reproposer ces photos
            marked, count = mark_suspect(raw_data, bad)
            if count:
                RawBusiness.model_validate(marked)
                await repo.write_raw_data(business["id"], marked)
    if present:
        await revalidate_site(slug, fresh.get("custom_domain"))
    return True


def non_negative_int(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("doit être positif ou nul")
    return number


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    for noisy in ("httpx", "httpcore", "hpack"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    parser = argparse.ArgumentParser(description="Détecte les photos filigranées sur les sites et les retire.")
    parser.add_argument("--apply", action="store_true", help="retire réellement les photos signalées (sinon : simulation)")
    parser.add_argument("--limit", type=non_negative_int, default=DEFAULT_LIMIT,
                        help=f"nombre maximal d'images évaluées (défaut {DEFAULT_LIMIT})")
    args = parser.parse_args(argv)

    async def run() -> ScanResult:
        from core.database import get_supabase

        return await scan(await get_supabase(), get_llm(), limit=args.limit, apply=args.apply)

    result = asyncio.run(run())
    mode = "corrigées" if args.apply else "à retirer (simulation, ajoutez --apply)"
    prefix = site_media_prefix()
    total = sum(len(v) for v in result.flagged.values())
    print(f"{total} photo(s) signalée(s) sur {len(result.flagged)} site(s), {mode} ; {result.unreadable} illisible(s).")
    for slug, urls in result.flagged.items():
        for url in urls:
            print(f"  - {slug} : {path_of(url, prefix)}")
    if result.skipped:
        print(f"{result.skipped} site(s) ignoré(s) car modifiés pendant le scan.")
    if result.failed or result.unrated:
        raise SystemExit(EXIT_FAILURE)


if __name__ == "__main__":
    main()
