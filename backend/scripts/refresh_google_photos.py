"""Relit les photos Google (12, avec leur auteur) et 30 avis de démos déjà générées.

Les démos générées avant le 09/12/2026 n'ont que 3 photos Google, sans savoir qui les a publiées : elles comptent
toutes comme photos de clients (2 au plus sur le site). Ce script met à jour ``raw_data.photos`` et
``raw_data.owner_photos`` ; le nom des auteurs n'est jamais enregistré. Le site n'est pas touché : il faut ensuite
le régénérer (``python -m agents.copywriter <slug> --refresh-media``). Les avis (30 au lieu de 10) servent aux
points forts du Copywriter ; les avis déjà affichés sur le site restent tels quels jusqu'à la régénération.

Simulation par défaut : liste les fiches et le coût estimé, sans appel à Apify. ``--apply`` appelle Apify
(10 fiches au plus, plafond 0,30 $) puis écrit sous ``business_lock``, après validation ``RawBusiness``.

Usage : ``python -m scripts.refresh_google_photos <slug> [<slug>…] [--apply]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys
from typing import Any

from agents.hunter import MAX_PHOTOS_KEPT, MAX_REVIEWS_KEPT, to_raw_reviews
from core.config import get_settings
from core.database import get_supabase
from core.locks import business_lock
from integrations.apify_maps import (
    MAX_REFRESH_PLACES,
    PRICE_PER_IMAGE,
    PRICE_PER_PLACE,
    PRICE_PER_REVIEW,
    MapsPlace,
    fetch_place_photos,
    place_photos,
)
from schemas.raw_business import RawBusiness

logger = logging.getLogger("vitro.refresh_google_photos")

MAX_CHARGE_USD = 0.50  # minimum accepté par Apify ; 10 démos au plus (~0,026 $ chacune)


def updated_raw(raw_data: dict[str, Any], place: MapsPlace) -> dict[str, Any] | None:
    """``raw_data`` avec les nouvelles photos (propriétaire d'abord) et les avis relus, validé ; None si la fiche n'a
    ni photo ni avis. Des avis absents de la réponse ne remplacent jamais ceux déjà connus."""
    photos = place_photos(place)[:MAX_PHOTOS_KEPT]
    reviews = to_raw_reviews(place.reviews)
    if not photos and not reviews:
        return None
    data = dict(raw_data)
    if photos:
        data |= {"photos": [url for url, _ in photos], "owner_photos": [url for url, own in photos if own]}
    if reviews:
        data |= {"reviews": reviews, "review_count": max(place.reviews_count, int(raw_data.get("review_count") or 0))}
    return RawBusiness.model_validate(data).model_dump(mode="json")


async def run(slugs: list[str], apply: bool) -> int:
    db = await get_supabase()
    rows = (await db.table("businesses").select("id, slug, raw_data").in_("slug", slugs).execute()).data or []
    found = {row["slug"]: row for row in rows}
    targets: dict[str, dict[str, Any]] = {}
    for slug in slugs:
        row = found.get(slug)
        place_id = ((row or {}).get("raw_data") or {}).get("google_place_id")
        if not place_id:
            print(f"{slug} : ignoré ({'introuvable' if row is None else 'pas de fiche Google'})")
            continue
        targets[place_id] = row
    if not targets:
        return 1
    estimate = len(targets) * (PRICE_PER_PLACE + MAX_PHOTOS_KEPT * PRICE_PER_IMAGE + MAX_REVIEWS_KEPT * PRICE_PER_REVIEW)
    print(f"{len(targets)} fiche(s) : {', '.join(r['slug'] for r in targets.values())} ; coût estimé ~{estimate:.3f} $")
    if not apply:
        print("Simulation : rien n'est appelé ni écrit (--apply pour lancer).")
        return 0

    settings = get_settings()
    if settings.apify_api_token is None:
        print("VITRO_APIFY_API_TOKEN absent.")
        return 1
    result = await fetch_place_photos(
        token=settings.apify_api_token.get_secret_value(),
        actor_id=settings.apify_gmaps_actor_id,
        place_ids=list(targets),
        max_charge_usd=MAX_CHARGE_USD,
    )
    print(f"Apify : {len(result.places)} fiche(s) relue(s), coût ~{result.cost_usd:.3f} $")
    for place in result.places:
        row = targets.get(place.place_id)
        if row is None:
            continue
        try:
            async with business_lock(row["id"]):  # même processus seulement : lancer quand le QG est calme
                fresh = (await db.table("businesses").select("raw_data").eq("id", row["id"]).single().execute()).data
                new_raw = updated_raw((fresh or {}).get("raw_data") or {}, place)
                if new_raw is None:
                    print(f"{row['slug']} : ni photo ni avis trouvés, inchangé")
                    continue
                await db.table("businesses").update({"raw_data": new_raw}).eq("id", row["id"]).execute()
        except Exception as exc:  # noqa: BLE001 - une fiche en échec n'arrête pas les autres
            print(f"{row['slug']} : échec ({type(exc).__name__}), inchangé")
            continue
        print(f"{row['slug']} : {len(new_raw['photos'])} photo(s), dont {len(new_raw.get('owner_photos', []))} "
              f"du propriétaire, {len(new_raw['reviews'])} avis ; régénérer : python -m agents.copywriter {row['slug']} --refresh-media")
    return 0


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description="Relit les photos Google de démos existantes (simulation par défaut).")
    parser.add_argument("slugs", nargs="+")
    parser.add_argument("--apply", action="store_true", help="appelle Apify et écrit les photos")
    args = parser.parse_args()
    slugs = list(dict.fromkeys(args.slugs))
    if len(slugs) > MAX_REFRESH_PLACES:
        sys.exit(f"{MAX_REFRESH_PLACES} démos au plus par lancement.")
    sys.exit(asyncio.run(run(slugs, args.apply)))


if __name__ == "__main__":
    main()
