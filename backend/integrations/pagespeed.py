"""Score de performance mobile via Google PageSpeed Insights (gratuit, 25 000 req/jour)."""

from __future__ import annotations

import base64
import binascii
import logging
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

logger = logging.getLogger("vitro.pagespeed")

API_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"

# Erreurs Lighthouse signifiant « le site ne répond pas correctement » : c'est un
# argument de vente (site cassé), pas une panne de notre côté.
_UNREACHABLE_MARKERS = (
    "FAILED_DOCUMENT_REQUEST",
    "ERRORED_DOCUMENT_REQUEST",
    "DNS_FAILURE",
    "NO_FCP",
    "PROTOCOL_TIMEOUT",
    "NOT_HTML",
    "INSECURE_DOCUMENT_REQUEST",
)


class PageSpeedError(RuntimeError):
    """Échec de notre côté (quota, panne API) : on ne peut pas juger le site."""


def _is_retryable(exc: BaseException) -> bool:
    if isinstance(exc, httpx.TransportError):
        return True
    return isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (429, 500, 502, 503, 504)


@retry(
    retry=retry_if_exception(_is_retryable),
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=2, max=20),
    reraise=True,
)
async def _call(client: httpx.AsyncClient, url: str, api_key: str) -> httpx.Response:
    response = await client.get(
        API_URL,
        params={"url": url, "strategy": "mobile", "category": "performance", "key": api_key},
        timeout=120.0,
    )
    if response.status_code in (429, 500, 502, 503, 504):
        response.raise_for_status()
    return response


async def mobile_score(client: httpx.AsyncClient, url: str, api_key: str) -> int:
    """Score mobile 0-100. 0 si le site est inaccessible ou cassé. Lève ``PageSpeedError`` sinon."""
    try:
        response = await _call(client, url, api_key)
    except httpx.HTTPError as exc:
        raise PageSpeedError(f"PageSpeed indisponible : {exc}") from exc

    data = response.json()
    if response.status_code == 200:
        score = data.get("lighthouseResult", {}).get("categories", {}).get("performance", {}).get("score")
        if score is None:  # audit incomplet : la page n'a pas pu être chargée
            return 0
        return round(float(score) * 100)

    message = str(data.get("error", {}).get("message", ""))
    if any(marker in message for marker in _UNREACHABLE_MARKERS):
        return 0
    raise PageSpeedError(f"PageSpeed HTTP {response.status_code} : {message[:200]}")


# --- Audit détaillé (comparateur ancien site / démo) ---------------------------------------------------------

SCREENSHOT_PREFIXES = ("data:image/jpeg;base64,", "data:image/webp;base64,")
MAX_SCREENSHOT_CHARS = 300_000


class MobileAudit(BaseModel):
    """Mesures mobile d'une page. Une mesure absente reste ``None`` : on n'invente rien."""

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    score: int
    unreachable: bool = False
    screenshot: str | None = None
    lcp_seconds: float | None = None
    page_weight_kb: int | None = None
    mobile_viewport: bool | None = None
    final_url: str | None = None


def _valid_screenshot(value: Any) -> str | None:
    """Capture gardée seulement si c'est une vraie image jpeg/webp en base64, de taille raisonnable."""
    if not isinstance(value, str) or len(value) > MAX_SCREENSHOT_CHARS:
        return None
    prefix = next((p for p in SCREENSHOT_PREFIXES if value.startswith(p)), None)
    if prefix is None:
        return None
    payload = value[len(prefix):]
    if not payload:
        return None
    try:
        base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        return None
    return value


def _numeric(audits: dict[str, Any], key: str) -> float | None:
    value = (audits.get(key) or {}).get("numericValue")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _parse_audit(data: dict[str, Any]) -> MobileAudit:
    result = data.get("lighthouseResult") or {}
    score = (result.get("categories") or {}).get("performance", {}).get("score")
    if score is None:
        return MobileAudit(score=0, unreachable=True)
    audits = result.get("audits") or {}
    lcp = _numeric(audits, "largest-contentful-paint")
    weight = _numeric(audits, "total-byte-weight")
    viewport = (audits.get("viewport-insight") or {}).get("score")
    final_url = result.get("finalDisplayedUrl")
    return MobileAudit(
        score=round(float(score) * 100),
        screenshot=_valid_screenshot(((audits.get("final-screenshot") or {}).get("details") or {}).get("data")),
        lcp_seconds=round(lcp / 1000, 1) if lcp is not None else None,
        page_weight_kb=round(weight / 1000) if weight is not None else None,
        mobile_viewport=True if viewport == 1 else False if viewport == 0 else None,
        final_url=final_url if isinstance(final_url, str) else None,
    )


async def mobile_audit(client: httpx.AsyncClient, url: str, api_key: str) -> MobileAudit:
    """Audit mobile détaillé. Page inaccessible : ``unreachable=True, score=0``. Panne de notre côté : ``PageSpeedError``."""
    try:
        response = await _call(client, url, api_key)
    except httpx.HTTPError as exc:
        raise PageSpeedError(f"PageSpeed indisponible : {type(exc).__name__}") from exc

    try:
        data = response.json()
    except ValueError as exc:
        raise PageSpeedError(f"PageSpeed HTTP {response.status_code} : réponse illisible") from exc
    if not isinstance(data, dict):
        raise PageSpeedError(f"PageSpeed HTTP {response.status_code} : réponse inattendue")
    if response.status_code == 200:
        return _parse_audit(data)

    message = str((data.get("error") or {}).get("message", ""))
    if any(marker in message for marker in _UNREACHABLE_MARKERS):
        return MobileAudit(score=0, unreachable=True)
    raise PageSpeedError(f"PageSpeed HTTP {response.status_code} : {message[:200]}")
