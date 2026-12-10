"""Crée (ou met à jour) le bucket public des photos de sites. Idempotent.

Usage : ``python -m scripts.setup_storage`` (depuis backend/).
"""

from __future__ import annotations

import asyncio

from core.database import get_supabase

BUCKET = "site-media"
OPTIONS = {
    "public": True,  # lecture publique (les sites l'affichent) ; écriture réservée à la clé secrète
    "file_size_limit": 3 * 1024 * 1024,
    "allowed_mime_types": ["image/webp", "image/jpeg"],
}


async def main() -> None:
    db = await get_supabase()
    existing = {b.name for b in await db.storage.list_buckets()}
    if BUCKET in existing:
        await db.storage.update_bucket(BUCKET, OPTIONS)
        print(f"Bucket « {BUCKET} » mis à jour.")
    else:
        await db.storage.create_bucket(BUCKET, options=OPTIONS)
        print(f"Bucket « {BUCKET} » créé.")


if __name__ == "__main__":
    asyncio.run(main())
