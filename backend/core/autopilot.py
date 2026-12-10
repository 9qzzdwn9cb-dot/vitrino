"""Autopilote : une chasse puis des brouillons SMS par jour ouvré (heure de Paris), jusqu'à la file d'approbation.

Ne fait que lancer les missions existantes (même chemin que les routes POST /missions/hunt et /missions/outreach :
budgets, verrou, coupe-circuit). Jamais d'envoi, jamais de changement de statut. Aucune donnée personnelle ici.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from math import floor
from typing import Any, Literal, Protocol
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict

from core.costs import EST_COST_PER_MESSAGE, EST_COST_PER_PLACE, EST_COST_PER_SITE
from core.database import fetch_all
from core.jobs import Job

logger = logging.getLogger("vitro.autopilot")

PARIS = ZoneInfo("Europe/Paris")
AUTOPILOT_REQUESTER = "autopilote"  # agent_jobs.requested_by
WINDOW_END_HOUR = 18  # plus aucun lancement à partir de 18 h (Paris)
MAX_TARGETS = 10
TICK_SECONDS = 300.0
RECENT_RUNS = 14
RUN_NOW_COOLDOWN_SECONDS = 60.0


class AutopilotError(Exception):
    """Erreur typée de l'Autopilote (lecture/écriture impossible, base non migrée)."""


class TargetLimitError(AutopilotError):
    """Plus de 10 cibles."""


class DuplicateTargetError(AutopilotError):
    """Cible (métier, ville) déjà présente."""


class TargetNotFoundError(AutopilotError):
    """Cible inconnue."""


class AutopilotSettings(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    enabled: bool
    run_hour: int
    daily_cap_usd: Decimal
    outreach_limit: int
    last_run_on: date | None = None


class AutopilotTarget(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    id: str
    niche: str
    city: str
    max_places: int
    generate: bool
    enabled: bool
    last_run_at: datetime | None = None
    created_at: datetime


# -----------------------------------------------------------------------------
# Fonctions pures
# -----------------------------------------------------------------------------


def start_of_paris_day(now: datetime) -> datetime:
    """Minuit de Paris du jour de ``now``, en UTC."""
    local = now.astimezone(PARIS)
    return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


def paris_today(now: datetime) -> date:
    """Jour de Paris de ``now`` (aware)."""
    return now.astimezone(PARIS).date()


def should_run(settings: AutopilotSettings, now: datetime) -> bool:
    """Actif, jour ouvré de Paris, ``run_hour`` <= heure de Paris < 18, pas déjà lancé aujourd'hui.

    Rattrapage le jour même seulement : un jour passé manqué n'est jamais rejoué.
    """
    if not settings.enabled:
        return False
    local = now.astimezone(PARIS)
    if local.weekday() >= 5:
        return False
    if not settings.run_hour <= local.hour < WINDOW_END_HOUR:
        return False
    return settings.last_run_on is None or settings.last_run_on < local.date()


def next_run_at(settings: AutopilotSettings, now: datetime) -> datetime | None:
    """Prochain créneau (heure de Paris) ; ``None`` si désactivé. Un créneau d'aujourd'hui déjà ouvert est renvoyé tel quel."""
    if not settings.enabled:
        return None
    local = now.astimezone(PARIS)
    day = local.date()
    done_today = settings.last_run_on is not None and settings.last_run_on >= day
    if done_today or local.hour >= WINDOW_END_HOUR or day.weekday() >= 5:
        day += timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return datetime.combine(day, time(settings.run_hour), tzinfo=PARIS)


def pick_target(targets: list[AutopilotTarget]) -> AutopilotTarget | None:
    """Cible active la moins récemment chassée (jamais chassée d'abord), départage created_at puis id."""
    active = [t for t in targets if t.enabled]
    if not active:
        return None
    epoch = datetime.min.replace(tzinfo=UTC)
    return min(active, key=lambda t: (t.last_run_at is not None, t.last_run_at or epoch, t.created_at, t.id))


@dataclass(frozen=True)
class Plan:
    hunt_places: int | None  # None : pas de chasse
    outreach_limit: int
    hunt_estimate_usd: float
    outreach_estimate_usd: float


def hunt_estimate(places: int, generate: bool) -> float:
    return places * (EST_COST_PER_PLACE + (EST_COST_PER_SITE if generate else 0.0))


def plan_estimate(target: AutopilotTarget | None, outreach_limit: int, daily_cap_usd: float) -> Plan:
    """Chasse + brouillons doivent tenir dans le plafond Autopilote.

    Les brouillons sont réservés d'abord (réduits si le plafond est minuscule), la chasse prend le reste :
    ``max_places`` réduit à ce qui tient (min 1), sinon pas de chasse.
    """
    eps = 1e-9
    limit = max(0, min(outreach_limit, floor((daily_cap_usd + eps) / EST_COST_PER_MESSAGE)))
    outreach_cost = limit * EST_COST_PER_MESSAGE
    if target is None:
        return Plan(None, limit, 0.0, outreach_cost)
    per_place = EST_COST_PER_PLACE + (EST_COST_PER_SITE if target.generate else 0.0)
    fits = floor((daily_cap_usd - outreach_cost + eps) / per_place)
    places = min(target.max_places, fits)
    if places < 1:
        return Plan(None, limit, 0.0, outreach_cost)
    return Plan(places, limit, hunt_estimate(places, target.generate), outreach_cost)


# -----------------------------------------------------------------------------
# Dépôts
# -----------------------------------------------------------------------------


class AutopilotStore(Protocol):
    async def get_settings(self) -> AutopilotSettings: ...
    async def update_settings(
        self, *, enabled: bool, run_hour: int, daily_cap_usd: Decimal, outreach_limit: int
    ) -> None: ...
    async def list_targets(self) -> list[AutopilotTarget]: ...
    async def add_target(self, *, niche: str, city: str, max_places: int, generate: bool) -> AutopilotTarget: ...
    async def update_target(
        self, target_id: str, *, enabled: bool | None, max_places: int | None, generate: bool | None
    ) -> AutopilotTarget: ...
    async def delete_target(self, target_id: str) -> None: ...
    async def reserve_day(self, today: date) -> bool: ...
    async def mark_target_run(self, target_id: str, at: datetime) -> None: ...
    async def recent_runs(self, limit: int) -> list[Job]: ...
    async def spent_today(self, since: datetime) -> float: ...


def _same_target(niche: str, city: str, other: AutopilotTarget) -> bool:
    return other.niche.casefold() == niche.casefold() and other.city.casefold() == city.casefold()


class MemoryAutopilotStore:
    """En mémoire (tests, ou aucune base branchée)."""

    def __init__(self, settings: AutopilotSettings | None = None) -> None:
        self.settings = settings or AutopilotSettings(
            enabled=False, run_hour=7, daily_cap_usd=Decimal("0.50"), outreach_limit=5
        )
        self.targets: list[AutopilotTarget] = []
        self.runs: list[Job] = []

    async def get_settings(self) -> AutopilotSettings:
        return self.settings

    async def update_settings(
        self, *, enabled: bool, run_hour: int, daily_cap_usd: Decimal, outreach_limit: int
    ) -> None:
        self.settings = self.settings.model_copy(update={
            "enabled": enabled, "run_hour": run_hour, "daily_cap_usd": daily_cap_usd, "outreach_limit": outreach_limit,
        })

    async def list_targets(self) -> list[AutopilotTarget]:
        return list(self.targets)

    async def add_target(self, *, niche: str, city: str, max_places: int, generate: bool) -> AutopilotTarget:
        if len(self.targets) >= MAX_TARGETS:
            raise TargetLimitError(f"{MAX_TARGETS} cibles au plus")
        if any(_same_target(niche, city, t) for t in self.targets):
            raise DuplicateTargetError("Cette cible existe déjà")
        target = AutopilotTarget(
            id=str(uuid.uuid4()), niche=niche, city=city, max_places=max_places, generate=generate, enabled=True,
            created_at=datetime.now(UTC),
        )
        self.targets.append(target)
        return target

    async def update_target(
        self, target_id: str, *, enabled: bool | None, max_places: int | None, generate: bool | None
    ) -> AutopilotTarget:
        for i, t in enumerate(self.targets):
            if t.id == target_id:
                changes = {k: v for k, v in (("enabled", enabled), ("max_places", max_places), ("generate", generate))
                           if v is not None}
                self.targets[i] = t.model_copy(update=changes)
                return self.targets[i]
        raise TargetNotFoundError("Cible introuvable")

    async def delete_target(self, target_id: str) -> None:
        before = len(self.targets)
        self.targets = [t for t in self.targets if t.id != target_id]
        if len(self.targets) == before:
            raise TargetNotFoundError("Cible introuvable")

    async def reserve_day(self, today: date) -> bool:
        s = self.settings
        if not s.enabled or (s.last_run_on is not None and s.last_run_on >= today):
            return False
        self.settings = s.model_copy(update={"last_run_on": today})
        return True

    async def mark_target_run(self, target_id: str, at: datetime) -> None:
        for i, t in enumerate(self.targets):
            if t.id == target_id:
                self.targets[i] = t.model_copy(update={"last_run_at": at})

    async def recent_runs(self, limit: int) -> list[Job]:
        return sorted(self.runs, key=lambda j: j.created_at, reverse=True)[:limit]

    async def spent_today(self, since: datetime) -> float:
        return float(sum(j.cost_usd for j in self.runs if j.created_at >= since))


def _target_from_row(r: dict[str, Any]) -> AutopilotTarget:
    return AutopilotTarget(
        id=str(r["id"]), niche=r["niche"], city=r["city"], max_places=int(r["max_places"]),
        generate=bool(r["generate"]), enabled=bool(r["enabled"]),
        last_run_at=datetime.fromisoformat(r["last_run_at"]) if r.get("last_run_at") else None,
        created_at=datetime.fromisoformat(r["created_at"]),
    )


class SupabaseAutopilotRepository:
    def __init__(self, db: Any) -> None:
        self._db = db

    async def get_settings(self) -> AutopilotSettings:
        rows = (
            await self._db.table("autopilot_settings")
            .select("enabled,run_hour,daily_cap_usd,outreach_limit,last_run_on")
            .limit(1)
            .execute()
        ).data
        if not rows:
            raise AutopilotError("Réglages de l'Autopilote absents (migration 030 non appliquée ?)")
        r = rows[0]
        return AutopilotSettings(
            enabled=bool(r["enabled"]), run_hour=int(r["run_hour"]), daily_cap_usd=Decimal(str(r["daily_cap_usd"])),
            outreach_limit=int(r["outreach_limit"]),
            last_run_on=date.fromisoformat(r["last_run_on"]) if r.get("last_run_on") else None,
        )

    async def update_settings(
        self, *, enabled: bool, run_hour: int, daily_cap_usd: Decimal, outreach_limit: int
    ) -> None:
        data = (
            await self._db.table("autopilot_settings")
            .update({
                "enabled": enabled, "run_hour": run_hour, "daily_cap_usd": str(daily_cap_usd),
                "outreach_limit": outreach_limit, "updated_at": datetime.now(UTC).isoformat(),
            })
            .eq("id", True)
            .execute()
        ).data
        if not data:
            raise AutopilotError("Réglages de l'Autopilote absents (migration 030 non appliquée ?)")

    async def list_targets(self) -> list[AutopilotTarget]:
        rows = await fetch_all(self._db.table("autopilot_targets").select("*"), "created_at", "id")
        return [_target_from_row(r) for r in rows]

    async def add_target(self, *, niche: str, city: str, max_places: int, generate: bool) -> AutopilotTarget:
        existing = await self.list_targets()
        if len(existing) >= MAX_TARGETS:
            raise TargetLimitError(f"{MAX_TARGETS} cibles au plus")
        if any(_same_target(niche, city, t) for t in existing):
            raise DuplicateTargetError("Cette cible existe déjà")
        try:
            data = (
                await self._db.table("autopilot_targets")
                .insert({"niche": niche, "city": city, "max_places": max_places, "generate": generate})
                .execute()
            ).data
        except Exception as exc:  # noqa: BLE001
            if getattr(exc, "code", None) == "23505":  # index unique (lower(niche), lower(city))
                raise DuplicateTargetError("Cette cible existe déjà") from exc
            raise
        return _target_from_row(data[0])

    async def update_target(
        self, target_id: str, *, enabled: bool | None, max_places: int | None, generate: bool | None
    ) -> AutopilotTarget:
        changes = {k: v for k, v in (("enabled", enabled), ("max_places", max_places), ("generate", generate))
                   if v is not None}
        data = (await self._db.table("autopilot_targets").update(changes).eq("id", target_id).execute()).data
        if not data:
            raise TargetNotFoundError("Cible introuvable")
        return _target_from_row(data[0])

    async def delete_target(self, target_id: str) -> None:
        data = (await self._db.table("autopilot_targets").delete().eq("id", target_id).execute()).data
        if not data:
            raise TargetNotFoundError("Cible introuvable")

    async def reserve_day(self, today: date) -> bool:
        """Réservation atomique : un seul backend / tick gagne la journée (0 ligne = un autre a gagné ou désactivé)."""
        iso = today.isoformat()
        data = (
            await self._db.table("autopilot_settings")
            .update({"last_run_on": iso})
            .eq("id", True)
            .eq("enabled", True)
            .or_(f"last_run_on.is.null,last_run_on.lt.{iso}")
            .execute()
        ).data
        return bool(data)

    async def mark_target_run(self, target_id: str, at: datetime) -> None:
        await self._db.table("autopilot_targets").update({"last_run_at": at.isoformat()}).eq("id", target_id).execute()

    async def recent_runs(self, limit: int) -> list[Job]:
        data = (
            await self._db.table("agent_jobs")
            .select("*")
            .eq("requested_by", AUTOPILOT_REQUESTER)
            .order("created_at", desc=True)
            .order("id")
            .limit(limit)
            .execute()
        ).data
        return [Job.model_validate(row) for row in data]

    async def spent_today(self, since: datetime) -> float:
        """Même règle que JobStore.spent_since : cost_usd (réservé tant que la mission tourne, réel ensuite)."""
        rows = await fetch_all(
            self._db.table("agent_jobs").select("id,cost_usd")
            .eq("requested_by", AUTOPILOT_REQUESTER).gte("created_at", since.isoformat()),
            "created_at", "id",
        )
        return float(sum(float(r["cost_usd"] or 0) for r in rows))


# -----------------------------------------------------------------------------
# Orchestration
# -----------------------------------------------------------------------------

Launcher = Callable[[Literal["HUNT", "OUTREACH"], dict[str, Any], float], Awaitable[object]]
Notify = Callable[[str, str], Awaitable[None]]  # (titre, corps) : nombres seulement
Clock = Callable[[], datetime]


@dataclass
class AutopilotReport:
    ran: bool
    reason: str  # "ok" ou la raison du non-lancement
    hunt_places: int | None = None
    hunt_launched: bool = False
    outreach_requested: int = 0
    outreach_launched: bool = False


def _refusal(exc: Exception) -> str:
    code = getattr(exc, "status_code", None)
    return f"HTTP {code}" if isinstance(code, int) else type(exc).__name__


def _summary(report: AutopilotReport, target: AutopilotTarget | None) -> str:
    parts: list[str] = []
    if report.hunt_launched and target is not None:
        parts.append(f"chasse lancée ({target.niche}, {target.city}, {report.hunt_places} lieux)")
    elif target is not None and report.hunt_places is not None:
        parts.append("chasse refusée")
    elif target is None:
        parts.append("aucune cible active")
    else:
        parts.append("chasse hors plafond")
    if report.outreach_launched:
        parts.append(f"{report.outreach_requested} brouillons demandés")
    elif report.outreach_requested:
        parts.append("brouillons refusés")
    return "Autopilote : " + ", ".join(parts)


async def run_autopilot(
    *,
    store: AutopilotStore,
    launcher: Launcher,
    notify: Notify,
    clock: Clock = lambda: datetime.now(UTC),
    force: bool = False,
) -> AutopilotReport:
    """Un passage. ``force`` (run-now) ignore l'heure et le jour mais PAS l'interrupteur, et ne touche pas last_run_on."""
    now = clock()
    try:
        settings = await store.get_settings()
    except Exception as exc:  # noqa: BLE001 — échec fermé : rien sans réglages lisibles
        logger.warning("Autopilote : réglages illisibles (%s), rien lancé", type(exc).__name__)
        return AutopilotReport(False, "settings_unreadable")
    if not settings.enabled:
        return AutopilotReport(False, "disabled")
    if not force:
        if not should_run(settings, now):
            return AutopilotReport(False, "not_due")
    # Plafond PAR JOUR DE PARIS, toutes passes confondues (planifiées et run-now).
    try:
        remaining = float(settings.daily_cap_usd) - await store.spent_today(start_of_paris_day(now))
    except Exception as exc:  # noqa: BLE001 — échec fermé
        logger.warning("Autopilote : dépenses du jour illisibles (%s), rien lancé", type(exc).__name__)
        return AutopilotReport(False, "spent_unreadable")
    if remaining <= 1e-9:
        logger.info("Autopilote : plafond du jour atteint")
        return AutopilotReport(False, "cap_reached")
    if not force:
        try:
            reserved = await store.reserve_day(paris_today(now))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : réservation de la journée impossible (%s), rien lancé", type(exc).__name__)
            return AutopilotReport(False, "reservation_failed")
        if not reserved:
            logger.info("Autopilote : journée déjà réservée par un autre passage")
            return AutopilotReport(False, "reservation_lost")

    try:
        targets = await store.list_targets()
    except Exception as exc:  # noqa: BLE001 — cibles illisibles : pas de chasse, les brouillons peuvent partir
        logger.warning("Autopilote : cibles illisibles (%s), pas de chasse", type(exc).__name__)
        targets = []
    target = pick_target(targets)
    plan = plan_estimate(target, settings.outreach_limit, remaining)
    report = AutopilotReport(True, "ok", hunt_places=plan.hunt_places, outreach_requested=plan.outreach_limit)

    if target is not None and plan.hunt_places is not None:
        params = {"niche": target.niche, "city": target.city, "max_places": plan.hunt_places,
                  "generate": target.generate}
        try:
            await launcher("HUNT", params, plan.hunt_estimate_usd)
            report.hunt_launched = True
        except Exception as exc:  # noqa: BLE001 — refus (budget, pause, déjà en cours…) : n'empêche pas l'autre mission
            logger.warning("Autopilote : chasse non lancée (%s)", _refusal(exc))
        if report.hunt_launched:
            try:
                await store.mark_target_run(target.id, now)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Autopilote : rotation de cible non enregistrée (%s)", type(exc).__name__)
    else:
        logger.info("Autopilote : pas de chasse (cible=%s, plafond)", "oui" if target else "non")

    if plan.outreach_limit > 0:
        try:
            await launcher("OUTREACH", {"limit": plan.outreach_limit}, plan.outreach_estimate_usd)
            report.outreach_launched = True
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : brouillons non lancés (%s)", _refusal(exc))

    logger.info("Autopilote : chasse=%s (%s lieux), brouillons=%s (%s)", report.hunt_launched, plan.hunt_places,
                report.outreach_launched, plan.outreach_limit)
    try:
        await notify("Autopilote", _summary(report, target)[:300])
    except Exception as exc:  # noqa: BLE001 — un échec de push est ignoré
        logger.warning("Autopilote : notification non envoyée (%s)", type(exc).__name__)
    return report


async def autopilot_loop(tick: Callable[[], Awaitable[object]], interval: float = TICK_SECONDS) -> None:
    """Boucle de fond : ne meurt jamais sur une exception ; s'arrête sur l'annulation."""
    while True:
        try:
            await tick()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Autopilote : passage en échec")
        await asyncio.sleep(interval)
