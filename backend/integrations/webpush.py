"""Envoi Web Push (pywebpush) vers les appareils du fondateur.

Appel bloquant exécuté dans un thread (``asyncio.to_thread``) avec timeout explicite. 404/410 = abonnement mort,
supprimé. Les endpoints ne sont jamais journalisés en entier.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pywebpush import WebPushException, webpush

from core.config import Settings, get_settings
from core.push import PushStore, StoredSubscription

logger = logging.getLogger("vitro.webpush")

PUSH_TTL_SECONDS = 6 * 3600
PUSH_TIMEOUT_SECONDS = 10.0
MAX_PAYLOAD_BYTES = 1024
GONE_STATUSES = frozenset({404, 410})
_warned_disabled = False


class PushPayload(BaseModel):
    """Charge utile affichée par le service worker du QG. ``url`` = chemin relatif du QG, jamais une URL externe."""

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=300)
    url: str = Field(min_length=1, max_length=200)

    @field_validator("url")
    @classmethod
    def _relative(cls, value: str) -> str:
        if not value.startswith("/") or value.startswith("//") or "\\" in value or any(ord(c) < 32 for c in value):
            raise ValueError("url : chemin relatif du QG uniquement")
        return value

    def to_json(self) -> str:
        data = json.dumps(self.model_dump(), ensure_ascii=False, separators=(",", ":"))
        if len(data.encode()) > MAX_PAYLOAD_BYTES:
            raise ValueError("charge utile Web Push > 1 ko")
        return data


def _short(endpoint: str) -> str:
    return endpoint[:40] + "…"


def push_available(settings: Settings | None = None) -> bool:
    """Vrai si les clés VAPID sont configurées ; sinon journalise une seule fois."""
    global _warned_disabled
    s = settings or get_settings()
    if s.push_enabled:
        return True
    if not _warned_disabled:
        _warned_disabled = True
        logger.warning("Web Push désactivé : VITRO_VAPID_PUBLIC_KEY / PRIVATE_KEY / SUBJECT absents ou mal formés (clé mal copiée, sujet sans « mailto: »)")
    return False


def _send_blocking(sub: StoredSubscription, data: str, settings: Settings) -> int | None:
    """Retourne None si envoyé, sinon le code HTTP d'erreur (0 : erreur sans réponse). Bloquant."""
    assert settings.vapid_private_key is not None and settings.vapid_subject is not None
    try:
        webpush(
            subscription_info={"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
            data=data,
            vapid_private_key=settings.vapid_private_key.get_secret_value(),
            vapid_claims={"sub": settings.vapid_subject},
            ttl=PUSH_TTL_SECONDS,
            headers={"Urgency": "normal"},
            timeout=PUSH_TIMEOUT_SECONDS,
        )
    except WebPushException as exc:
        response: Any = getattr(exc, "response", None)
        return int(response.status_code) if response is not None else 0
    except Exception:  # noqa: BLE001 - clé invalide, réseau… : jamais d'arrêt de la boucle
        logger.warning("Web Push : erreur d'envoi vers %s", _short(sub.endpoint), exc_info=False)
        return 0
    return None


async def broadcast(store: PushStore, payload: PushPayload, settings: Settings | None = None) -> tuple[int, int]:
    """Envoie à tous les abonnements. Retourne ``(envoyés, supprimés)``."""
    s = settings or get_settings()
    if not push_available(s):
        return 0, 0
    data = payload.to_json()
    sent = removed = 0
    for sub in await store.list_all():
        status = await asyncio.to_thread(_send_blocking, sub, data, s)
        if status is None:
            sent += 1
            try:
                await store.touch_success(sub.endpoint)
            except Exception:  # noqa: BLE001
                logger.warning("last_success_at non mis à jour pour %s", _short(sub.endpoint))
        elif status in GONE_STATUSES:
            await store.delete(sub.endpoint)
            removed += 1
            logger.info("Abonnement push expiré supprimé (%s)", _short(sub.endpoint))
        else:
            logger.warning("Web Push refusé (HTTP %s) pour %s", status, _short(sub.endpoint))
    return sent, removed
