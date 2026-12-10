"""Passe les sites v1 (sans ``archetype``) en mise en page v2 : archétype d'après le métier + sections d'après les données.

Simulation par défaut (affiche slug, métier, archétype, sections) ; ``--apply`` écrit réellement, par le même chemin
que ``PUT /businesses/{slug}/layout`` (validation ``SiteConfig``, version archivée, revalidation). Un site invalide
est sauté et signalé, jamais écrit. Seuls les statuts éditables sont traités.

Usage : ``python -m scripts.migrate_v2 [--apply] [--slug SLUG]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from agents.concierge import EDITABLE_STATUSES, ConciergeError, SupabaseConciergeRepository, apply_layout
from core.database import fetch_all, get_supabase
from core.layout import archetype_for_niche, choose_sections
from schemas.site_config import SiteConfig

logger = logging.getLogger("vitro.migrate_v2")

NOTE = "Migration mise en page v2"


@dataclass(frozen=True, slots=True)
class LayoutPlan:
    slug: str
    niche: str
    archetype: str
    sections: list[dict[str, Any]]


class SkippedSite(Exception):
    """Site non migrable (message lisible)."""


def niche_of(row: dict[str, Any]) -> str:
    raw = row.get("raw_data") or {}
    niche = raw.get("niche") if isinstance(raw, dict) else None
    return niche if isinstance(niche, str) else ""


def needs_migration(row: dict[str, Any]) -> bool:
    config = row.get("site_config")
    return isinstance(config, dict) and not config.get("archetype") and row.get("status") in EDITABLE_STATUSES


def plan_layout(row: dict[str, Any]) -> LayoutPlan:
    """Calcule la mise en page d'un commerce (pur). Lève ``SkippedSite`` si son site_config est invalide."""
    try:
        config = SiteConfig.model_validate(row["site_config"])
    except ValidationError as exc:
        raise SkippedSite(f"site_config invalide ({exc.error_count()} erreur(s))") from exc
    niche = niche_of(row)
    archetype = archetype_for_niche(niche)
    sections = [s.model_dump(mode="json") for s in choose_sections(config, archetype, seed=row["slug"])]
    return LayoutPlan(row["slug"], niche, archetype, sections)


def format_plan(plan: LayoutPlan) -> str:
    sections = ", ".join(f"{s['type']}:{s['variant']}" for s in plan.sections)
    return f"{plan.slug} | {plan.niche or '(métier inconnu)'} | {plan.archetype} | {sections}"


async def run(*, apply: bool, slug: str | None = None) -> int:
    db = await get_supabase()
    query = db.table("businesses").select("id, slug, status, custom_domain, site_config, raw_data").not_.is_(
        "site_config", "null"
    )
    if slug:
        query = query.eq("slug", slug)
    rows = [r for r in await fetch_all(query, "slug") if needs_migration(r)]
    repo = SupabaseConciergeRepository(db)
    done = skipped = 0
    for row in rows:
        try:
            plan = plan_layout(row)
            if apply:
                await apply_layout(repo, row, plan.archetype, None, plan.sections, admin="migrate_v2", note=NOTE,
                                   require_v1=True)
            print(("ÉCRIT   " if apply else "SIMULÉ  ") + format_plan(plan))
            done += 1
        except (SkippedSite, ConciergeError) as exc:
            skipped += 1
            print(f"SAUTÉ   {row['slug']} : {exc}")
    print(f"{done} site(s) {'migré(s)' if apply else 'à migrer (simulation, rien d’écrit)'}, {skipped} sauté(s).")
    return skipped


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description="Passe les sites v1 en mise en page v2.")
    parser.add_argument("--apply", action="store_true", help="écrit réellement (sinon simulation)")
    parser.add_argument("--slug", help="ne traite que ce commerce")
    args = parser.parse_args()
    asyncio.run(run(apply=args.apply, slug=args.slug))


if __name__ == "__main__":
    main()
