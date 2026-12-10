"""Insère un commerce FICTIF au statut SCRAPED, comme le fera le Hunter.

Usage (depuis backend/) :
    python -m scripts.seed_raw_business
    python -m agents.copywriter atelier-lea-coiffure

Données entièrement fictives (SIRET fictif valide, téléphone de la plage de fiction ARCEP).
Volontairement imparfaites : un avis négatif, un avis trop court, des prix manquants,
aucune photo (-> image de secours du métier).
"""

from __future__ import annotations

import asyncio

from core.database import get_supabase
from schemas.raw_business import RawBusiness

SLUG = "atelier-lea-coiffure"

RAW = {
    "name": "Atelier Léa Coiffure",
    "niche": "coiffeur",
    "city": "Bordeaux",
    "address": "18 rue Sainte-Catherine, 33000 Bordeaux",
    "phone": "+33536491234",
    "description": "Salon de coiffure mixte, coloration végétale.",
    "categories": ["Salon de coiffure", "Coloriste"],
    "opening_hours": ["Mar–Ven : 09h30 – 19h00", "Samedi : 09h00 – 17h00", "Dim–Lun : fermé"],
    "rating": 4.7,
    "review_count": 63,
    "reviews": [
        {"author": "Nadia B.", "text": "Léa a parfaitement compris ce que je voulais, coupe impeccable et "
         "conseils précieux pour l'entretien. Je reviendrai !", "rating": 5},
        {"author": "Thomas G.", "text": "Rendez-vous décalé deux fois, assez déçu de l'organisation.", "rating": 2},
        {"author": "Inès", "text": "Super", "rating": 5},
        {"author": "Marc D.", "text": "Coloration végétale très réussie, le résultat est naturel et mes cheveux "
         "sont en meilleure santé.", "rating": 5},
        {"author": "Claire P.", "text": "Ambiance calme et chaleureuse, on se sent bien accueilli. "
         "Prix raisonnables pour le centre-ville.", "rating": 4},
    ],
    "photos": [],
    "services": [
        {"name": "Coupe femme", "price": "38 €"},
        {"name": "Coupe homme", "price": "24 €"},
        {"name": "Coloration végétale"},
        {"name": "Balayage", "description": "Effet soleil naturel, sur rendez-vous."},
    ],
    "legal": {
        "company_name": "Atelier Léa SARL (démo fictive)",
        "siret": "90000002000009",
        "head_office_address": "18 rue Sainte-Catherine, 33000 Bordeaux",
        "director": "Léa Moreau",
    },
}


async def seed() -> None:
    raw = RawBusiness.model_validate(RAW)
    db = await get_supabase()
    row = {
        "slug": SLUG,
        "name": raw.name,
        "niche": raw.niche,
        "phone": raw.phone,
        "address": raw.address,
        "siret": raw.legal.siret,
        "status": "SCRAPED",
        "site_config": None,
        "raw_data": raw.model_dump(mode="json"),
    }
    saved = (await db.table("businesses").upsert(row, on_conflict="slug").execute()).data[0]
    print(f"OK : {saved['slug']} (status={saved['status']})")


if __name__ == "__main__":
    asyncio.run(seed())
