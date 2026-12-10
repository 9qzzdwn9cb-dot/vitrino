"""Ajoute les redirections 301 de l'ancien site (``site_config.redirects``) aux sites déjà générés.

Simulation par défaut : affiche, par site, le slug et les redirections calculées (les chemins sont publics). Aucune
exploration réseau : on part de ``raw_data.material.old_pages`` quand il existe, sinon des seules pages de l'ancien site
déjà stockées (``material.source_url`` / ``website``). Un ``redirects`` déjà présent n'est jamais écrasé.

``--apply`` écrit sous ``business_lock`` sur le site RELU : validation ``SiteConfig``, garde-fou
``assert_site_media_only``, version ``EDIT`` archivée, puis revalidation du site.

Usage : ``python -m scripts.add_redirects [--apply]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from supabase import AsyncClient

from agents.concierge import SupabaseConciergeRepository
from agents.copywriter import FALLBACK_URLS, revalidate_site
from core.database import fetch_all
from core.locks import business_lock
from core.media_guard import assert_site_media_only, image_urls
from core.redirects import build_redirects
from schemas.site_config import SiteConfig, default_sections

logger = logging.getLogger("vitro.add_redirects")

STATUSES = ("GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE")
VERSION_NOTE = "Redirections 301 de l'ancien site"
EXIT_FAILURE = 1


def known_old_pages(raw_data: dict[str, Any] | None) -> tuple[list[tuple[str, str | None]], str | None]:
    """(pages [(chemin ou URL, titre)], hôte de l'ancien site) d'après ce qui est DÉJÀ stocké. Aucun réseau."""
    if not raw_data:
        return [], None
    material = raw_data.get("material") or {}
    source = material.get("source_url") or raw_data.get("website")
    pages: list[tuple[str, str | None]] = [
        (p["path"], p.get("title")) for p in material.get("old_pages") or [] if isinstance(p, dict) and p.get("path")
    ]
    if not pages and source:  # matériel ancien : seule l'URL de départ est connue (utile si elle a un chemin)
        pages = [(source, None)]
    host = urlsplit(source).hostname if source else None
    return pages, host


def section_types(config: dict[str, Any]) -> list[str]:
    parsed = SiteConfig.model_validate(config)
    return [s.type for s in (parsed.sections or default_sections(parsed))]


def plan_redirects(business: dict[str, Any]) -> dict[str, str]:
    """Redirections à ajouter ({} si rien à faire : déjà présentes, pas de page connue, site invalide)."""
    config = business.get("site_config") or {}
    if config.get("redirects"):
        return {}
    pages, host = known_old_pages(business.get("raw_data"))
    if not pages:
        return {}
    return build_redirects(pages, section_types(config), host)


@dataclass(slots=True)
class Result:
    planned: dict[str, dict[str, str]] = field(default_factory=dict)
    written: int = 0
    skipped: int = 0
    failed: int = 0


async def write_one(repo: Any, business: dict[str, Any]) -> bool:
    """Écrit sous verrou sur le site relu. False : rien à écrire (site modifié ou déjà pourvu)."""
    slug = business["slug"]
    async with business_lock(business["id"]):
        fresh = await repo.get_business_by_id(business["id"])
        if fresh is None or not fresh.get("site_config"):
            print(f"  ignoré : {slug} (introuvable ou sans site)")
            return False
        redirects = plan_redirects(fresh)
        if not redirects:
            print(f"  ignoré : {slug} (déjà pourvu ou rien à rediriger)")
            return False
        config = fresh["site_config"]
        validated = SiteConfig.model_validate({**config, "redirects": redirects}).model_dump(mode="json")
        assert_site_media_only(validated, FALLBACK_URLS | image_urls(config))
        await repo.write_site_config(business["id"], validated)
        try:
            await repo.insert_version(
                {"business_id": business["id"], "site_config": validated, "source": "EDIT",
                 "note": VERSION_NOTE, "created_by": "add_redirects"}
            )
        except Exception:  # noqa: BLE001 - le site est déjà à jour
            logger.warning("Version de %s non archivée", slug, exc_info=True)
    await revalidate_site(slug, fresh.get("custom_domain"))
    return True


async def run(db: AsyncClient, *, apply: bool) -> Result:
    query = (
        db.table("businesses").select("id, slug, custom_domain, site_config, raw_data")
        .not_.is_("site_config", "null").in_("status", list(STATUSES))
    )
    rows = await fetch_all(query, "id")
    repo = SupabaseConciergeRepository(db)
    result = Result()
    for row in rows:
        try:
            redirects = plan_redirects(row)
            if not redirects:
                continue
            result.planned[row["slug"]] = redirects
            if apply:
                if await write_one(repo, row):
                    result.written += 1
                else:
                    result.skipped += 1
        except Exception as exc:  # noqa: BLE001 - un site en échec ne bloque pas les autres
            result.failed += 1
            print(f"  ECHEC : {row.get('slug')} ({type(exc).__name__}: {exc})")
    return result


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description="Ajoute les redirections 301 de l'ancien site aux sites existants.")
    parser.add_argument("--apply", action="store_true", help="écrit réellement (sinon : simulation)")
    args = parser.parse_args(argv)

    async def go() -> Result:
        from core.database import get_supabase

        return await run(await get_supabase(), apply=args.apply)

    result = asyncio.run(go())
    for slug, redirects in result.planned.items():
        print(f"{slug} : {len(redirects)} redirection(s)")
        if not args.apply:
            for old, target in redirects.items():
                print(f"  {old} -> {target}")
    mode = f"{result.written} écrit(s), {result.skipped} ignoré(s)" if args.apply else "simulation, ajoutez --apply"
    print(f"{len(result.planned)} site(s) concerné(s) ({mode}).")
    if result.failed:
        raise SystemExit(EXIT_FAILURE)


if __name__ == "__main__":
    main()
