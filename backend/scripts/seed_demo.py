"""Insère (ou met à jour) le site de démonstration `boulangerie-martin`.

Usage (depuis backend/) :
    python -m scripts.seed_demo

Le site_config passe par SiteConfig (Pydantic strict) avant écriture, comme le
feront les agents. Données entièrement fictives (SIRET, téléphone de fiction ARCEP).
"""

from __future__ import annotations

import asyncio

from core.database import get_supabase
from schemas.site_config import SiteConfig

DEMO_SLUG = "boulangerie-martin"

DEMO_CONFIG = {
    "theme": {"primaryColor": "#8B4513", "secondaryColor": "#FFF4E6", "fontStyle": "classic"},
    "hero": {
        "headline": "Le vrai pain au levain, cuit chaque matin à Lyon",
        "subheadline": "Boulangerie artisanale depuis 1987 : farines locales, viennoiseries pur beurre "
        "et gâteaux sur commande.",
        "ctaText": "Appeler la boulangerie",
        "ctaLink": "tel:+33465711234",
        "heroImage": "https://images.unsplash.com/photo-1509440159596-0249088772ff"
        "?w=1600&q=75&auto=format&fit=crop",
    },
    "socialProof": {
        "rating": 4.8,
        "reviewCount": 142,
        "featuredReviews": [
            {"author": "Camille R.", "text": "La meilleure tradition du quartier, croustillante à souhait. "
             "Accueil toujours souriant."},
            {"author": "Julien M.", "text": "Les croissants sont incroyables, on sent le vrai beurre. "
             "Je fais le détour tous les dimanches."},
            {"author": "Sophie L.", "text": "Gâteau d'anniversaire commandé pour 12 personnes : "
             "magnifique et délicieux."},
        ],
    },
    "servicesOrMenu": [
        {"name": "Baguette tradition", "price": "1,30 €", "description": "Levain naturel, fermentation lente."},
        {"name": "Pain de campagne au levain", "price": "4,80 €", "description": "Farine T80 d'un moulin du Rhône."},
        {"name": "Croissant pur beurre", "price": "1,40 €"},
        {"name": "Pain au chocolat", "price": "1,60 €"},
        {"name": "Tarte aux pralines", "price": "3,90 €", "description": "La spécialité lyonnaise, à la part."},
        {"name": "Gâteaux sur commande", "price": "Sur devis", "description": "Anniversaires, mariages, baptêmes."},
    ],
    "practicalInfo": {
        "hours": ["Mar–Sam : 06h30 – 19h30", "Dimanche : 07h00 – 13h00", "Lundi : fermé"],
        "address": "12 rue de la République, 69002 Lyon",
        "googleMapsEmbedUrl": "https://www.google.com/maps?q=12+rue+de+la+R%C3%A9publique+69002+Lyon&output=embed",
    },
    "legal": {
        "companyName": "Boulangerie Martin SARL (démo fictive)",
        "siret": "90000001000018",
        "address": "12 rue de la République, 69002 Lyon",
        "contact": "+33465711234",
        "publicationDirector": "Paul Martin",
    },
}


async def seed() -> None:
    config = SiteConfig.model_validate(DEMO_CONFIG)  # lève une erreur si le contrat n'est pas respecté
    row = {
        "slug": DEMO_SLUG,
        "name": "Boulangerie Martin",
        "niche": "boulangerie",
        "phone": "+33465711234",
        "address": config.practical_info.address,
        "siret": config.legal.siret,
        "status": "GENERATED",
        "site_config": config.model_dump(mode="json"),
    }
    db = await get_supabase()
    saved = (await db.table("businesses").upsert(row, on_conflict="slug").execute()).data[0]
    print(f"OK : {saved['slug']} (status={saved['status']}, id={saved['id']})")


def main() -> None:
    asyncio.run(seed())


if __name__ == "__main__":
    main()
