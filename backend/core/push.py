"""Abonnements Web Push : validation stricte (anti-SSRF) et stockage (table ``push_subscriptions``)."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Protocol
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel

MAX_ENDPOINT_LEN = 1000
_B64URL_RE = re.compile(r"^[A-Za-z0-9_-]+={0,2}$")
# Services push des navigateurs : l'endpoint est appelé par le serveur, donc liste fermée (SSRF).
PUSH_HOSTS_EXACT = frozenset({"web.push.apple.com", "fcm.googleapis.com"})
PUSH_HOST_SUFFIXES = (".push.services.mozilla.com", ".notify.windows.com")


def is_allowed_push_endpoint(endpoint: str) -> bool:
    """https, sans identifiants ni port exotique, hôte d'un service push connu."""
    if not endpoint.isascii() or len(endpoint) > MAX_ENDPOINT_LEN or any(c.isspace() or ord(c) < 32 for c in endpoint):
        return False
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username is not None or parts.password is not None:
        return False
    if port not in (None, 443) or not host:
        return False
    return host in PUSH_HOSTS_EXACT or any(host.endswith(s) and len(host) > len(s) for s in PUSH_HOST_SUFFIXES)


def _check_endpoint(value: str) -> str:
    if not is_allowed_push_endpoint(value):
        raise ValueError("endpoint refusé : https et service push connu uniquement")
    return value


class _Body(BaseModel):
    model_config = ConfigDict(
        strict=True, extra="forbid", alias_generator=to_camel, validate_by_alias=True, validate_by_name=True
    )


class PushKeys(_Body):
    p256dh: str = Field(min_length=1, max_length=200)
    auth: str = Field(min_length=1, max_length=100)

    @field_validator("p256dh", "auth")
    @classmethod
    def _b64(cls, value: str) -> str:
        if not _B64URL_RE.fullmatch(value):
            raise ValueError("clé base64url attendue")
        return value


class PushSubscriptionIn(_Body):
    endpoint: str = Field(min_length=1, max_length=MAX_ENDPOINT_LEN)
    keys: PushKeys
    label: str | None = Field(default=None, min_length=1, max_length=80)

    _endpoint = field_validator("endpoint")(lambda cls, v: _check_endpoint(v))  # noqa: E731

    @field_validator("label")
    @classmethod
    def _label(cls, value: str | None) -> str | None:
        if value is not None and any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("caractères de contrôle interdits")
        return value.strip() if value else value


class PushUnsubscribeIn(_Body):
    endpoint: str = Field(min_length=1, max_length=MAX_ENDPOINT_LEN)


class StoredSubscription(BaseModel):
    """Abonnement relu de la base (jamais renvoyé par l'API : p256dh et auth sont des secrets)."""

    model_config = ConfigDict(frozen=True)

    endpoint: str
    p256dh: str
    auth: str


class PushStore(Protocol):
    async def upsert(self, sub: PushSubscriptionIn) -> bool:
        """Crée ou met à jour par endpoint ; ``True`` si créé."""
        ...

    async def delete(self, endpoint: str) -> None: ...
    async def list_all(self) -> list[StoredSubscription]: ...
    async def touch_success(self, endpoint: str) -> None: ...


class SupabasePushStore:
    def __init__(self, db: Any) -> None:
        self._db = db

    async def upsert(self, sub: PushSubscriptionIn) -> bool:
        existing = (
            await self._db.table("push_subscriptions").select("id").eq("endpoint", sub.endpoint).limit(1).execute()
        ).data
        await self._db.table("push_subscriptions").upsert(
            {"endpoint": sub.endpoint, "p256dh": sub.keys.p256dh, "auth": sub.keys.auth, "label": sub.label},
            on_conflict="endpoint",
        ).execute()
        return not existing

    async def delete(self, endpoint: str) -> None:
        await self._db.table("push_subscriptions").delete().eq("endpoint", endpoint).execute()

    async def list_all(self) -> list[StoredSubscription]:
        from core.database import fetch_all

        rows = await fetch_all(
            self._db.table("push_subscriptions").select("endpoint,p256dh,auth"), "created_at", "id"
        )
        return [StoredSubscription(endpoint=r["endpoint"], p256dh=r["p256dh"], auth=r["auth"]) for r in rows]

    async def touch_success(self, endpoint: str) -> None:
        await self._db.table("push_subscriptions").update({"last_success_at": datetime.now(UTC).isoformat()}).eq(
            "endpoint", endpoint
        ).execute()
