"""Accès base du calendrier des obligations (tables ``obligation_settings`` et ``obligation_events``)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any, Protocol

from core.database import fetch_all
from core.obligations import DIGEST_KIND, ObligationEvent, ObligationSettings

DIGEST_RETENTION_DAYS = 60


class ObligationsStore(Protocol):
    async def get_settings(self) -> ObligationSettings: ...
    async def save_settings(self, settings: ObligationSettings) -> None: ...
    async def list_events(self) -> list[ObligationEvent]: ...
    async def upsert_event(self, event: ObligationEvent) -> None: ...
    async def delete_event(self, kind: str, period: str) -> None: ...
    async def try_mark_digest(self, day: date) -> bool: ...


class SupabaseObligationsStore:
    def __init__(self, db: Any) -> None:
        self._db = db

    async def get_settings(self) -> ObligationSettings:
        rows = (
            await self._db.table("obligation_settings")
            .select("company_created_on,urssaf_periodicity,domain_renewal_on")
            .limit(1)
            .execute()
        ).data
        if not rows:
            return ObligationSettings()
        r = rows[0]
        return ObligationSettings(
            company_created_on=date.fromisoformat(r["company_created_on"]) if r.get("company_created_on") else None,
            urssaf_periodicity=r.get("urssaf_periodicity") or "QUARTERLY",
            domain_renewal_on=date.fromisoformat(r["domain_renewal_on"]) if r.get("domain_renewal_on") else None,
        )

    async def save_settings(self, settings: ObligationSettings) -> None:
        await self._db.table("obligation_settings").upsert(
            {
                "id": True,
                "company_created_on": settings.company_created_on.isoformat() if settings.company_created_on else None,
                "urssaf_periodicity": settings.urssaf_periodicity,
                "domain_renewal_on": settings.domain_renewal_on.isoformat() if settings.domain_renewal_on else None,
                "updated_at": datetime.now(UTC).isoformat(),
            },
            on_conflict="id",
        ).execute()

    async def list_events(self) -> list[ObligationEvent]:
        rows = await fetch_all(
            self._db.table("obligation_events").select("kind,period,done_on,amount_cents"), "kind", "period"
        )
        return [
            ObligationEvent(
                kind=r["kind"], period=r["period"], done_on=date.fromisoformat(r["done_on"]),
                amount_cents=r.get("amount_cents"),
            )
            for r in rows
        ]

    async def upsert_event(self, event: ObligationEvent) -> None:
        await self._db.table("obligation_events").upsert(
            {
                "kind": event.kind,
                "period": event.period,
                "done_on": event.done_on.isoformat(),
                "amount_cents": event.amount_cents,
            },
            on_conflict="kind,period",
        ).execute()

    async def delete_event(self, kind: str, period: str) -> None:
        await self._db.table("obligation_events").delete().eq("kind", kind).eq("period", period).execute()

    async def try_mark_digest(self, day: date) -> bool:
        """Réserve l'envoi du jour : ``False`` si déjà marqué (sûr après un redémarrage). Purge les vieux marqueurs."""
        cutoff = (day - timedelta(days=DIGEST_RETENTION_DAYS)).isoformat()
        await self._db.table("obligation_events").delete().eq("kind", DIGEST_KIND).lt("done_on", cutoff).execute()
        inserted = (
            await self._db.table("obligation_events")
            .upsert(
                {"kind": DIGEST_KIND, "period": day.isoformat(), "done_on": day.isoformat()},
                on_conflict="kind,period",
                ignore_duplicates=True,
            )
            .execute()
        ).data
        return bool(inserted)
