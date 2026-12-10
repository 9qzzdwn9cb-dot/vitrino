"""API publique Recherche d'Entreprises (recherche-entreprises.api.gouv.fr).

Gratuite, sans clé, limitée à 7 requêtes/seconde : les appels sont espacés par
un sémaphore + délai, avec retries sur 429/5xx.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

API_URL = "https://recherche-entreprises.api.gouv.fr/search"

_rate_limit = asyncio.Semaphore(4)


class EntreprisesApiError(RuntimeError):
    pass


def _is_retryable(exc: BaseException) -> bool:
    if isinstance(exc, httpx.TransportError):
        return True
    return isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (429, 500, 502, 503, 504)


@retry(
    retry=retry_if_exception(_is_retryable),
    stop=stop_after_attempt(4),
    wait=wait_exponential(multiplier=1, max=10),
    reraise=True,
)
async def _get(client: httpx.AsyncClient, params: dict[str, str | int]) -> dict[str, Any]:
    async with _rate_limit:
        response = await client.get(API_URL, params=params, timeout=20.0)
        await asyncio.sleep(0.6)  # 4 en parallèle x 0,6 s ≈ 6,7 req/s max
    response.raise_for_status()
    data: dict[str, Any] = response.json()
    return data


async def search(client: httpx.AsyncClient, query: str, postal_code: str, per_page: int = 10) -> list[dict[str, Any]]:
    """Entreprises correspondant à ``query`` ayant un établissement dans ``postal_code``."""
    try:
        data = await _get(client, {"q": query, "code_postal": postal_code, "per_page": per_page})
    except httpx.HTTPError as exc:
        raise EntreprisesApiError(f"Recherche d'Entreprises indisponible : {exc}") from exc
    results: list[dict[str, Any]] = data.get("results") or []
    return results
