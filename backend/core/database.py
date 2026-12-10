"""Client Supabase asynchrone partagé (clé secrète sb_secret_..., backend uniquement)."""

from __future__ import annotations

import asyncio
from typing import Any

from supabase import AsyncClient, acreate_client

from core.config import get_settings

_client: AsyncClient | None = None
_lock = asyncio.Lock()


async def get_supabase() -> AsyncClient:
    """Retourne le client Supabase, créé une seule fois par processus.

    Utilisable directement ou comme dépendance FastAPI :
    ``db: AsyncClient = Depends(get_supabase)``.
    """
    global _client
    if _client is None:
        async with _lock:
            if _client is None:
                settings = get_settings()
                _client = await acreate_client(
                    str(settings.supabase_url).rstrip("/"),
                    settings.supabase_secret_key.get_secret_value(),
                )
    return _client


MISSING_COLUMN_CODES = frozenset({"42703", "PGRST204"})
MIGRATION_011_HINT = "colonnes sellability_score / siret_status absentes : appliquer la migration 011 (database/migrations/011_hunter_v2.sql)"
MIGRATION_034_HINT = "colonnes lead_source / contact_request_id absentes : appliquer la migration 034 (database/migrations/034_lead_source.sql)"
MIGRATION_034_JOBS_HINT = (
    "types de mission ADD_BUSINESS / PLACE_SEARCH refusés par agent_jobs_kind_check : appliquer la migration 034 "
    "qui étend cette contrainte (ajout de ces deux valeurs)"
)
CHECK_VIOLATION_CODE = "23514"


def is_check_violation_error(exc: BaseException) -> bool:
    """Erreur PostgREST « contrainte CHECK violée » (23514)."""
    return getattr(exc, "code", None) == CHECK_VIOLATION_CODE


def is_missing_column_error(exc: BaseException) -> bool:
    """Erreur PostgREST « colonne inconnue » (42703 / PGRST204) : migration pas encore appliquée. Rien d'autre."""
    return getattr(exc, "code", None) in MISSING_COLUMN_CODES


POSTGREST_PAGE = 1000


async def fetch_all(query: Any, *order: str) -> list[dict[str, Any]]:
    """Lit TOUTES les lignes (PostgREST plafonne à 1000) : ordre explicite puis ``.range()`` jusqu'à un lot incomplet."""
    for column in order:
        query = query.order(column)
    rows: list[dict[str, Any]] = []
    start = 0
    while True:
        batch = (await query.range(start, start + POSTGREST_PAGE - 1).execute()).data
        rows += batch
        if len(batch) < POSTGREST_PAGE:
            return rows
        start += POSTGREST_PAGE
