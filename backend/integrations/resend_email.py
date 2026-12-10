"""Envoi d'e-mails transactionnels via l'API HTTP de Resend.

Ne journalise jamais la clé, l'adresse du destinataire ni le contenu : seuls l'identifiant de la demande et le code
HTTP apparaissent dans les logs. L'en-tête ``Idempotency-Key`` fait dédupliquer Resend (pas de double envoi).
"""

from __future__ import annotations

import asyncio
import logging

import httpx

logger = logging.getLogger("vitro.resend")

API_URL = "https://api.resend.com/emails"
TIMEOUT_SECONDS = 10.0
MAX_ATTEMPTS = 3
BACKOFF_SECONDS = 1.0
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})


class ResendError(RuntimeError):
    """Échec d'envoi. ``status_code`` = code HTTP (None si réseau), ``retryable`` = une nouvelle tentative a un sens."""

    def __init__(self, message: str, *, status_code: int | None = None, retryable: bool = False) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retryable = retryable


async def send_email(
    client: httpx.AsyncClient,
    api_key: str,
    *,
    sender: str,
    to: str,
    subject: str,
    text: str,
    html: str,
    idempotency_key: str,
    reply_to: str | None = None,
    log_ref: str = "",
) -> None:
    """Envoie un e-mail. Lève ``ResendError`` après 3 essais (429 / 5xx / réseau) ou tout de suite (autre 4xx)."""
    body: dict[str, object] = {"from": sender, "to": [to], "subject": subject, "text": text, "html": html}
    if reply_to:
        body["reply_to"] = reply_to
    headers = {"Authorization": f"Bearer {api_key}", "Idempotency-Key": idempotency_key}

    last: ResendError | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            response = await client.post(API_URL, json=body, headers=headers, timeout=TIMEOUT_SECONDS)
        except httpx.TransportError as exc:  # timeout, connexion : on réessaie
            last = ResendError(f"Resend injoignable : {type(exc).__name__}", retryable=True)
        else:
            code = response.status_code
            if 200 <= code < 300:
                return
            retryable = code in RETRY_STATUSES
            last = ResendError(f"Resend HTTP {code}", status_code=code, retryable=retryable)
            if not retryable:
                break
        if attempt < MAX_ATTEMPTS:
            logger.warning("Resend : essai %s en échec (%s), demande %s", attempt, last.status_code or "réseau", log_ref)
            await asyncio.sleep(BACKOFF_SECONDS * 2 ** (attempt - 1))
    assert last is not None
    raise last
