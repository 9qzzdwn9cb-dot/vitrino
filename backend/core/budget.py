"""Budget mensuel des API : calculs purs (mois de Paris, seuils d'alerte). Aucun accès base ici (voir budget_repo.py)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field

PARIS = ZoneInfo("Europe/Paris")
THRESHOLDS: tuple[int, ...] = (50, 80, 100)
DEFAULT_MONTHLY_BUDGET_USD = Decimal("15")


class BudgetSettings(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    monthly_budget_usd: Decimal = Field(default=DEFAULT_MONTHLY_BUDGET_USD, gt=0, le=1000)
    block_at_limit: bool = True
    last_alert_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    last_alert_percent: int | None = None


def start_of_month_paris(now: datetime) -> datetime:
    """Minuit du 1er du mois de Paris, en UTC (``now`` doit être aware)."""
    local = now.astimezone(PARIS)
    return local.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


def month_key(now: datetime) -> str:
    local = now.astimezone(PARIS)
    return f"{local.year:04d}-{local.month:02d}"


def _dec(value: float | Decimal) -> Decimal:
    return value if isinstance(value, Decimal) else Decimal(str(value))


def percent_used(spent: float | Decimal, budget: float | Decimal) -> int:
    """Pourcentage consommé, entier arrondi vers le bas (budget nul ou négatif : 100 par prudence)."""
    b = _dec(budget)
    if b <= 0:
        return 100
    return int((_dec(spent) * 100) // b)


def threshold_reached(spent: float | Decimal, budget: float | Decimal) -> int | None:
    """Plus grand seuil (50 / 80 / 100) atteint : spent * 100 >= budget * seuil, en Decimal."""
    s, b = _dec(spent), _dec(budget)
    reached = [t for t in THRESHOLDS if s * 100 >= b * t]
    return max(reached) if reached else None


def alert_to_send(spent: float | Decimal, settings: BudgetSettings, now: datetime) -> int | None:
    """Seuil à notifier : atteint et supérieur au dernier notifié du même mois (autre mois = repart de zéro)."""
    reached = threshold_reached(spent, settings.monthly_budget_usd)
    if reached is None:
        return None
    if settings.last_alert_month == month_key(now) and (settings.last_alert_percent or 0) >= reached:
        return None
    return reached
