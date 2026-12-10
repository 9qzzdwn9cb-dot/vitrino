"""Accès base du budget mensuel (table ``budget_settings``, une seule ligne)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Protocol

from core.budget import BudgetSettings


class BudgetStore(Protocol):
    async def get_settings(self) -> BudgetSettings: ...
    async def save_settings(self, monthly_budget_usd: Decimal, block_at_limit: bool) -> None: ...
    async def try_mark_alert(self, month: str, percent: int) -> bool: ...


class MemoryBudgetStore:
    """Réglages en mémoire (défauts) : utilisé quand aucune base n'est branchée (tests)."""

    def __init__(self, settings: BudgetSettings | None = None) -> None:
        self.settings = settings or BudgetSettings()

    async def get_settings(self) -> BudgetSettings:
        return self.settings

    async def save_settings(self, monthly_budget_usd: Decimal, block_at_limit: bool) -> None:
        update: dict[str, Any] = {"monthly_budget_usd": monthly_budget_usd, "block_at_limit": block_at_limit}
        if monthly_budget_usd != self.settings.monthly_budget_usd:  # nouveau plafond : les seuils repartent de zéro
            update.update(last_alert_month=None, last_alert_percent=None)
        self.settings = self.settings.model_copy(update=update)

    async def try_mark_alert(self, month: str, percent: int) -> bool:
        s = self.settings
        if s.last_alert_month == month and (s.last_alert_percent or 0) >= percent:
            return False
        self.settings = s.model_copy(update={"last_alert_month": month, "last_alert_percent": percent})
        return True


class SupabaseBudgetStore:
    def __init__(self, db: Any) -> None:
        self._db = db

    async def _row(self) -> dict[str, Any] | None:
        rows = (
            await self._db.table("budget_settings")
            .select("monthly_budget_usd,block_at_limit,last_alert_month,last_alert_percent")
            .limit(1)
            .execute()
        ).data
        return rows[0] if rows else None

    async def get_settings(self) -> BudgetSettings:
        r = await self._row()
        if r is None:
            return BudgetSettings()
        return BudgetSettings(
            monthly_budget_usd=Decimal(str(r["monthly_budget_usd"])),
            block_at_limit=bool(r["block_at_limit"]),
            last_alert_month=r.get("last_alert_month"),
            last_alert_percent=r.get("last_alert_percent"),
        )

    async def save_settings(self, monthly_budget_usd: Decimal, block_at_limit: bool) -> None:
        row: dict[str, Any] = {
            "id": True,
            "monthly_budget_usd": str(monthly_budget_usd),
            "block_at_limit": block_at_limit,
            "updated_at": datetime.now(UTC).isoformat(),
        }
        current = await self._row()
        old = current.get("monthly_budget_usd") if current else None
        if old is None or Decimal(str(old)) != monthly_budget_usd:  # nouveau plafond : les seuils repartent de zéro
            row.update(last_alert_month=None, last_alert_percent=None)
        await self._db.table("budget_settings").upsert(row, on_conflict="id").execute()

    async def try_mark_alert(self, month: str, percent: int) -> bool:
        """Marque (month, percent) seulement si c'est un seuil neuf : UPDATE filtré sur les anciennes valeurs.

        Deux processus concurrents : un seul update trouve encore les anciennes valeurs, l'autre renvoie une liste vide.
        """
        r = await self._row()
        if r is None:
            return False
        old_month, old_percent = r.get("last_alert_month"), r.get("last_alert_percent")
        if old_month == month and (old_percent or 0) >= percent:
            return False
        query = self._db.table("budget_settings").update({"last_alert_month": month, "last_alert_percent": percent})
        query = query.is_("last_alert_month", "null") if old_month is None else query.eq("last_alert_month", old_month)
        query = query.is_("last_alert_percent", "null") if old_percent is None else query.eq("last_alert_percent", old_percent)
        return bool((await query.execute()).data)
