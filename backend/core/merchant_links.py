"""Lien de gestion du commerçant (/gerer) : jeton aléatoire, stocké uniquement sous forme d'empreinte SHA-256.

Le jeton n'apparaît qu'à la création (réponse au QG). Il n'est jamais journalisé, jamais repris dans une erreur.
Tout refus de vérification (introuvable, révoqué, expiré, autre commerce, statut non éligible) lève la même
``MerchantAuthError`` : aucun oracle pour distinguer les cas."""

from __future__ import annotations

import hashlib
import logging
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict
from supabase import AsyncClient

logger = logging.getLogger(__name__)

LINK_DAYS = 90
ELIGIBLE_STATUSES = frozenset({"TRIAL", "ACTIVE", "PAST_DUE"})
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
AUTH_ERROR_MESSAGE = "Lien invalide ou expiré."


class MerchantAuthError(Exception):
    """Lien refusé (message unique, voir module)."""

    def __init__(self) -> None:
        super().__init__(AUTH_ERROR_MESSAGE)


class MerchantContext(BaseModel):
    model_config = ConfigDict(frozen=True)

    business_id: str
    slug: str
    name: str
    status: str
    expires_at: datetime


class SiteState(BaseModel):
    """Ce que l'espace de gestion lit du site : bandeau actuel, mise en page v2 (bandeau possible), photos ajoutées."""

    model_config = ConfigDict(frozen=True)

    banner: dict[str, Any] | None = None
    banner_supported: bool = False
    uploads: int = 0


class LinkStatus(BaseModel):
    model_config = ConfigDict(frozen=True)

    created_at: datetime
    expires_at: datetime
    last_used_at: datetime | None = None


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_valid_token_format(token: str | None) -> bool:
    return bool(token) and TOKEN_RE.fullmatch(token or "") is not None


class MerchantLinkStore(Protocol):
    async def get_business(self, slug: str) -> dict[str, Any] | None:
        """``{id, slug, name, status}`` ou None."""
        ...

    async def create(self, business_id: str, created_by: str | None) -> tuple[str, datetime]: ...
    async def revoke_all(self, business_id: str) -> None: ...
    async def status(self, business_id: str) -> LinkStatus | None: ...
    async def verify(self, slug: str, token: str) -> MerchantContext: ...
    async def site_state(self, business_id: str) -> SiteState:
        """Bandeau actuel (camelCase), archétype présent, nombre de photos dans ``raw_data.uploads``."""
        ...


def _parse(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


class SupabaseMerchantLinkStore:
    def __init__(self, db: AsyncClient) -> None:
        self._db = db

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        data = (
            await self._db.table("businesses").select("id, slug, name, status").eq("slug", slug).limit(1).execute()
        ).data
        return data[0] if data else None

    async def revoke_all(self, business_id: str) -> None:
        await (
            self._db.table("merchant_links")
            .update({"revoked_at": datetime.now(UTC).isoformat()})
            .eq("business_id", business_id)
            .is_("revoked_at", "null")
            .execute()
        )

    async def create(self, business_id: str, created_by: str | None) -> tuple[str, datetime]:
        await self.revoke_all(business_id)
        token = new_token()
        now = datetime.now(UTC)
        expires = now + timedelta(days=LINK_DAYS)
        await self._db.table("merchant_links").insert({
            "business_id": business_id, "token_hash": token_hash(token), "created_at": now.isoformat(),
            "expires_at": expires.isoformat(), "created_by": created_by[:254] if created_by else None,
        }).execute()
        return token, expires

    async def status(self, business_id: str) -> LinkStatus | None:
        data = (
            await self._db.table("merchant_links")
            .select("created_at, expires_at, last_used_at")
            .eq("business_id", business_id)
            .is_("revoked_at", "null")
            .gt("expires_at", datetime.now(UTC).isoformat())
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        ).data
        if not data:
            return None
        row = data[0]
        return LinkStatus(
            created_at=_parse(row["created_at"]), expires_at=_parse(row["expires_at"]),
            last_used_at=_parse(row["last_used_at"]) if row.get("last_used_at") else None,
        )

    async def verify(self, slug: str, token: str) -> MerchantContext:
        if not is_valid_token_format(token):
            raise MerchantAuthError()
        rows = (
            await self._db.table("merchant_links")
            .select("id, business_id, expires_at, revoked_at")
            .eq("token_hash", token_hash(token))
            .limit(1)
            .execute()
        ).data
        if not rows:
            raise MerchantAuthError()
        link = rows[0]
        expires = _parse(link["expires_at"])
        if link.get("revoked_at") or expires <= datetime.now(UTC):
            raise MerchantAuthError()
        biz = (
            await self._db.table("businesses").select("id, slug, name, status").eq("id", link["business_id"])
            .limit(1).execute()
        ).data
        if not biz or biz[0]["slug"] != slug or biz[0]["status"] not in ELIGIBLE_STATUSES:
            raise MerchantAuthError()
        try:
            await self._db.table("merchant_links").update(
                {"last_used_at": datetime.now(UTC).isoformat()}
            ).eq("id", link["id"]).execute()
        except Exception as exc:  # noqa: BLE001 - jamais bloquant ; ni trace d'exception ni jeton dans le journal
            logger.warning("Lien de gestion : last_used_at non mis à jour (%s)", type(exc).__name__)
        return MerchantContext(
            business_id=biz[0]["id"], slug=biz[0]["slug"], name=biz[0]["name"], status=biz[0]["status"],
            expires_at=expires,
        )

    async def site_state(self, business_id: str) -> SiteState:
        data = (
            await self._db.table("businesses").select("site_config,uploads:raw_data->uploads")
            .eq("id", business_id).limit(1).execute()
        ).data
        row = data[0] if data else {}
        config = row.get("site_config")
        config = config if isinstance(config, dict) else {}
        banner = config.get("flashBanner")
        uploads = row.get("uploads")
        return SiteState(
            banner=banner if isinstance(banner, dict) else None,
            # Le bandeau n'est rendu que par la mise en page v2 (archétype) : sinon le Concierge le refuse.
            banner_supported=bool(config.get("archetype")),
            uploads=len(uploads) if isinstance(uploads, list) else 0,
        )
