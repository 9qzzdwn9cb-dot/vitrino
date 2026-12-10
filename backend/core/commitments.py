"""Délais promis aux clients (CGV, annexe RGPD art. 28) : calcul pur des échéances et des alertes.

Aucun accès base ici. Les jours ouvrés sont lundi-vendredi en heure de Paris, sans retrait des jours fériés
(choix prudent : l'échéance n'est jamais plus tardive que la vraie).
"""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict

PARIS = ZoneInfo("Europe/Paris")

CommitmentKind = Literal["MODIFICATION", "CONTENT_REMOVAL", "RIGHTS_REQUEST", "DATA_BREACH"]
# Seuls ces types s'annulent (erreur de saisie, 24 h). Violation de données et demande de droits se conservent
# (trace exigée par le RGPD art. 33.5 pour les violations) : une erreur se marque « traité » avec une note.
CANCELLABLE_KINDS: frozenset[str] = frozenset({"MODIFICATION", "CONTENT_REMOVAL"})
KINDS: tuple[CommitmentKind, ...] = ("MODIFICATION", "CONTENT_REMOVAL", "RIGHTS_REQUEST", "DATA_BREACH")

WARN_BEFORE = timedelta(hours=24)
RIGHTS_BUSINESS_DAYS = 2
_HOURS: dict[str, int] = {"MODIFICATION": 72, "CONTENT_REMOVAL": 48, "DATA_BREACH": 48}

LABELS: dict[str, str] = {
    "MODIFICATION": "Modification de contenu — 72 h (CGV art. 2)",
    "CONTENT_REMOVAL": "Retrait de contenu litigieux — 48 h (CGV 10.2)",
    "RIGHTS_REQUEST": "Demande de droits RGPD à transmettre — 2 jours ouvrés (annexe art. 28, point 9)",
    "DATA_BREACH": "Violation de données à notifier — 48 h (annexe art. 28, point 10)",
}
SHORT_LABELS: dict[str, str] = {
    "MODIFICATION": "Modification",
    "CONTENT_REMOVAL": "Retrait de contenu",
    "RIGHTS_REQUEST": "Demande de droits RGPD",
    "DATA_BREACH": "Violation de données",
}


class Commitment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    business_id: str | None
    business_name: str | None = None
    kind: CommitmentKind
    received_at: datetime
    due_at: datetime
    note: str | None = None
    message_id: str | None = None
    done_at: datetime | None = None
    warned_at: datetime | None = None
    overdue_notified_at: datetime | None = None
    created_at: datetime


def _aware(value: datetime) -> datetime:
    if value.tzinfo is None:
        raise ValueError("Date sans fuseau horaire")
    return value


def _add_business_days(start: datetime, days: int) -> datetime:
    """``start`` en heure de Paris ; la date avance de ``days`` jours ouvrés, l'heure locale est conservée."""
    day = start.date()
    if day.weekday() >= 5:  # week-end : le décompte part du lundi 00:00
        day += timedelta(days=7 - day.weekday())
        start = datetime.combine(day, time(0, 0), tzinfo=PARIS)
    left = days
    while left:
        day += timedelta(days=1)
        if day.weekday() < 5:
            left -= 1
    return datetime.combine(day, start.timetz().replace(tzinfo=None), tzinfo=PARIS)


def compute_due_at(kind: str, received_at: datetime) -> datetime:
    """Échéance en UTC. 72 h / 48 h : durée absolue ; 2 jours ouvrés : heure locale de Paris conservée."""
    received = _aware(received_at)
    if kind in _HOURS:
        return received.astimezone(UTC) + timedelta(hours=_HOURS[kind])  # UTC d'abord : l'arithmétique sur ZoneInfo est en heure murale
    if kind == "RIGHTS_REQUEST":
        return _add_business_days(received.astimezone(PARIS), RIGHTS_BUSINESS_DAYS).astimezone(UTC)
    raise ValueError(f"Type d'engagement inconnu : {kind}")


def warn_due(c: Commitment, now: datetime) -> bool:
    return c.done_at is None and c.warned_at is None and c.due_at - WARN_BEFORE <= now < c.due_at


def overdue_due(c: Commitment, now: datetime) -> bool:
    return c.done_at is None and c.overdue_notified_at is None and now >= c.due_at


def is_overdue(c: Commitment, now: datetime) -> bool:
    return c.done_at is None and now >= c.due_at


def modifications_this_month(rows: list[Commitment], business_id: str, now: datetime) -> int:
    """Modifications reçues (faites ou non) par ce commerce dans le mois de Paris courant."""
    local = now.astimezone(PARIS)
    start = datetime(local.year, local.month, 1, tzinfo=PARIS)
    end = datetime(local.year + (local.month == 12), local.month % 12 + 1, 1, tzinfo=PARIS)
    return sum(1 for c in rows if c.kind == "MODIFICATION" and c.business_id == business_id and start <= c.received_at < end)
