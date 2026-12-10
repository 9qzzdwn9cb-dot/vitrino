"""Purge RGPD des prospects inactifs (jamais devenus clients) depuis plus de 12 mois.

Simulation par défaut (affiche la liste) ; ``--apply`` supprime réellement.
Avant suppression, l'opposition (STOP) ou le fait d'avoir été contacté est conservé dans
``do_not_contact`` : OPT_OUT -> SIREN (toute l'entreprise) + téléphone (+ fiche Google) ;
CONTACTED -> uniquement l'établissement (SIRET, fiche Google, téléphone), pendant 3 ans.

Garde-fou massif : avec ``--apply``, si le nombre de prospects à purger dépasse ``--max-purge`` (50) ou
``--max-share`` (25 %) des commerces, rien n'est supprimé (code de sortie 3) sauf ``--force``.
``--summary`` n'affiche que des nombres (aucune donnée personnelle, ni dans la sortie ni dans les journaux).
Tout échec réel -> code de sortie 1 (le workflow GitHub passe au rouge).

Quatre phases, dans cet ordre : (1) prospects inactifs depuis 12 mois, (2) demandes de devis de plus de 12 mois,
(3) données des sites : 30 jours après la fin de l'essai ou du contrat (voir ``site_deletion_due``). La phase 3 vide
``site_config`` / ``custom_domain`` et supprime versions, visites, clics, devis et fichiers site-media ; la fiche
commerce, le CRM, les messages et les identifiants Stripe sont conservés. Un essai passe en DISCARDED, un ancien
client reste CHURNED. Garde-fou propre à la phase 3 : plus de ``--max-sites`` (10) sites éligibles -> rien n'est
supprimé pour cette phase (code 3) sauf ``--force``. Phase 4 (``scripts/purge_clients.py``) : anciens clients
archivés 3 ans après la fin du contrat, supprimés à 5 ans, et engagements clos supprimés à 5 ans (garde-fou
``--max-clients``, 10). Les phases sont indépendantes : une phase bloquée par son
garde-fou n'empêche pas l'autre de s'exécuter ni de rapporter son résultat.

Usage : ``python -m scripts.purge_prospects [--apply] [--summary] [--max-purge N] [--max-share P] [--max-sites N]
[--max-clients N] [--force]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from supabase import AsyncClient

from agents.outreach import OPT_OUT_RE
from core.config import get_settings
from core.database import get_supabase
from core.dnc import is_missing_column, is_missing_table, phone_key, siren_of, siret_key

logger = logging.getLogger("vitro.purge")

PURGEABLE_STATUSES = ("SCRAPED", "GENERATED", "READY_TO_SEND", "DISCARDED")
RETENTION_MONTHS = 12
PAGE = 1000


def _parse(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    moment = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def months_before(moment: datetime, months: int) -> datetime:
    """Même jour, ``months`` mois plus tôt (29/02 -> dernier jour du mois cible)."""
    total = moment.year * 12 + (moment.month - 1) - months
    year, month = divmod(total, 12)
    month += 1
    day = moment.day
    while True:
        try:
            return moment.replace(year=year, month=month, day=day)
        except ValueError:
            day -= 1


ACTIVITY_KEYS = ("created_at", "status_changed_at", "last_message_at", "last_event_at", "last_visit_at",
                 "last_follow_up_at")
# Ancien client = a payé au moins une fois (ACTIVE / PAST_DUE / CHURNED dans l'historique) : jamais purgé.
# Un essai jamais payé (passé par TRIAL seulement, puis DISCARDED à J+38) est purgé comme un prospect (étape 63),
# avec au minimum une inscription CONTACTED : il a forcément été contacté.
CLIENT_STATUSES = ("ACTIVE", "PAST_DUE", "CHURNED")
HISTORY_STATUSES = ("TRIAL", *CLIENT_STATUSES)
CONTACT_EVENT_KINDS = ("CALL", "SMS", "EMAIL", "VISIT")
DNC_CONTACTED_RETENTION_YEARS = 3


def last_activity(row: dict[str, Any]) -> datetime | None:
    dates = [d for key in ACTIVITY_KEYS if (d := _parse(row.get(key))) is not None]
    return max(dates) if dates else None


def dnc_reason(row: dict[str, Any]) -> str | None:
    """OPT_OUT si un message entrant OU une note du journal (quel que soit le statut) exprime une opposition ;
    CONTACTED si message sortant ou événement CALL/SMS/EMAIL/VISIT ; sinon None (rien à conserver)."""
    messages = row.get("messages") or []
    events = row.get("events") or []
    if any(m.get("direction") == "INBOUND" and OPT_OUT_RE.search(m.get("content") or "") for m in messages):
        return "OPT_OUT"
    if any(OPT_OUT_RE.search(e.get("content") or "") for e in events):
        return "OPT_OUT"
    if any(m.get("direction") == "OUTBOUND" for m in messages) or any(e.get("kind") in CONTACT_EVENT_KINDS for e in events):
        return "CONTACTED"
    if row.get("was_trial"):
        return "CONTACTED"  # un essai a forcément été contacté, même sans trace dans le journal
    return None


def select_purgeable(rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """Prospects à purger : statut jamais client, jamais passé par ACTIVE/PAST_DUE/CHURNED (``was_client`` ; un
    essai jamais payé est purgeable), pas de client Stripe, ET dernière activité strictement antérieure à 12 mois.
    Chaque ligne renvoyée porte ``last_activity`` et ``dnc_reason``."""
    cutoff = months_before(now if now.tzinfo else now.replace(tzinfo=UTC), RETENTION_MONTHS)
    selected: list[dict[str, Any]] = []
    for row in rows:
        if row.get("status") not in PURGEABLE_STATUSES:
            continue  # TRIAL / ACTIVE / PAST_DUE / CHURNED : jamais purgés
        if row.get("stripe_customer_id") or row.get("was_client"):
            continue  # ex-client (même repassé en DISCARDED) : conservé
        activity = last_activity(row)
        if activity is None or activity >= cutoff:
            continue
        selected.append({**row, "last_activity": activity, "dnc_reason": dnc_reason(row)})
    return selected


# -----------------------------------------------------------------------------
# Lecture (paginée : PostgREST plafonne à 1000 lignes)
# -----------------------------------------------------------------------------


async def _fetch_all(db: AsyncClient, table: str, columns: str, order: tuple[str, ...] = ("id",),
                     **filters_in: list[str]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    start = 0
    while True:
        query = db.table(table).select(columns)
        for column, values in filters_in.items():
            query = query.in_(column, values)
        for col in order:
            query = query.order(col)  # ordre stable : sans lui la pagination peut sauter ou doubler des lignes
        batch = (await query.range(start, start + PAGE - 1).execute()).data
        out.extend(batch)
        if len(batch) < PAGE:
            return out
        start += PAGE


def _latest(rows: list[dict[str, Any]], date_key: str) -> dict[str, datetime]:
    latest: dict[str, datetime] = {}
    for r in rows:
        moment = _parse(r.get(date_key))
        if moment is not None and (r["business_id"] not in latest or moment > latest[r["business_id"]]):
            latest[r["business_id"]] = moment
    return latest


def _group(rows: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        grouped.setdefault(r["business_id"], []).append(r)
    return grouped


async def load_rows(db: AsyncClient, *, ids: list[str] | None = None, with_content: bool = True) -> list[dict[str, Any]]:
    """Prospects (statuts purgeables) avec leurs dates d'activité. ``with_content=False`` (comptage) ne charge
    ni le contenu des messages ni celui des événements. ``ids`` : relecture ciblée avant suppression."""
    filters: dict[str, list[str]] = {"status": list(PURGEABLE_STATUSES)}
    if ids is not None:
        filters["id"] = ids
    businesses = await _fetch_all(
        db, "businesses", "id, slug, name, status, phone, siret, place_id:raw_data->>google_place_id, stripe_customer_id, "
        "created_at, status_changed_at",
        **filters)
    if not businesses:
        return []
    all_ids = [b["id"] for b in businesses]
    batches = [all_ids[i:i + 100] for i in range(0, len(all_ids), 100)]  # URL courte : lots de 100

    async def related(table: str, columns: str, order: tuple[str, ...] = ("id",), **extra: list[str]) -> list[dict[str, Any]]:
        parts = await asyncio.gather(*(_fetch_all(db, table, columns, order, business_id=batch, **extra) for batch in batches))
        return [r for part in parts for r in part]

    msg_cols = "business_id, direction, content, created_at" if with_content else "business_id, created_at"
    evt_cols = "business_id, kind, content, occurred_at" if with_content else "business_id, occurred_at"
    messages, events, visits, follow_ups, history = await asyncio.gather(
        related("messages", msg_cols), related("crm_events", evt_cols),
        related("site_visits", "business_id, last_at", ("business_id", "day")),
        related("follow_ups", "business_id, created_at"),
        related("status_history", "business_id, to_status", to_status=list(HISTORY_STATUSES)),
    )
    last_msg, last_evt = _latest(messages, "created_at"), _latest(events, "occurred_at")
    last_vis, last_fu = _latest(visits, "last_at"), _latest(follow_ups, "created_at")
    msg_by, evt_by = _group(messages), _group(events)
    was_client = {h["business_id"] for h in history if h.get("to_status") in CLIENT_STATUSES}
    was_trial = {h["business_id"] for h in history if h.get("to_status") == "TRIAL"}
    return [{
        **b,
        "last_message_at": last_msg.get(b["id"]), "last_event_at": last_evt.get(b["id"]),
        "last_visit_at": last_vis.get(b["id"]), "last_follow_up_at": last_fu.get(b["id"]),
        "was_client": b["id"] in was_client,
        "was_trial": b["id"] in was_trial,
        "messages": msg_by.get(b["id"], []) if with_content else [],
        "events": evt_by.get(b["id"], []) if with_content else [],
    } for b in businesses]


async def count_purgeable(db: AsyncClient | None = None, now: datetime | None = None) -> int:
    """Nombre de prospects purgeables (pour le QG). Lecture seule, sans charger le contenu des messages
    (le motif de conservation n'est pas nécessaire pour compter)."""
    db = db or await get_supabase()
    return len(select_purgeable(await load_rows(db, with_content=False), now or datetime.now(UTC)))


# -----------------------------------------------------------------------------
# Suppression
# -----------------------------------------------------------------------------


def _is_duplicate(exc: Exception) -> bool:
    text = str(exc).lower()
    return "23505" in text or "duplicate" in text


class PurgeError(RuntimeError):
    """La purge réelle ne peut pas écrire les lignes d'opposition : rien n'est supprimé."""


DEFAULT_MAX_PURGE = 50
DEFAULT_MAX_SHARE = 0.25
EXIT_FAILURE = 1
EXIT_GUARD = 3


class PurgeGuardError(PurgeError):
    """Garde-fou massif : trop de prospects à purger pour une exécution automatique. Rien n'est supprimé."""


@dataclass
class PurgeStats:
    """Sortie annexe de ``purge`` : échecs non attachés à un prospect précis."""

    total_businesses: int = 0
    retention_failed: bool = False
    media_failed: int = 0  # prospects supprimés dont les fichiers site-media n'ont pas pu l'être (à nettoyer)


def guard_breach(count: int, total: int, max_purge: int | None, max_share: float | None) -> str | None:
    """Message (nombres uniquement) si ``count`` dépasse le plafond absolu ou la part des commerces, sinon None.
    Chaque plafond s'applique seul s'il est fourni."""
    reasons: list[str] = []
    if max_purge is not None and count > max_purge:
        reasons.append(f"{count} prospect(s) à purger > plafond de {max_purge}")
    if max_share is not None and count > max_share * total:
        reasons.append(f"{count} prospect(s) à purger > {max_share:.0%} des {total} commerce(s)")
    return " ; ".join(reasons) or None


async def count_businesses(db: AsyncClient) -> int:
    """Nombre de commerces (toutes fiches), lu avec pagination et ordre explicite."""
    return len(await _fetch_all(db, "businesses", "id"))


def dnc_entries(row: dict[str, Any]) -> list[tuple[str, str]]:
    """Colonnes à écrire dans do_not_contact selon le motif. CONTACTED : établissement seulement (jamais le
    SIREN) ; OPT_OUT : SIREN entier + téléphone + fiche Google (le SIRET est couvert par le SIREN)."""
    place = str(row.get("place_id") or "")
    phone = phone_key(row.get("phone"))
    if row["dnc_reason"] == "OPT_OUT":
        entries = [("siren", siren_of(row.get("siret"))), ("phone", phone), ("place_id", place)]
    else:
        entries = [("siret", siret_key(row.get("siret"))), ("place_id", place), ("phone", phone)]
    return [(column, value) for column, value in entries if value]


async def record_dnc(db: AsyncClient, row: dict[str, Any], existing: set[tuple[str, str, str]]) -> None:
    """Insère les clés d'opposition (téléphone : 9 derniers chiffres, jamais le numéro complet), toujours en clair
    et normalisées : le déclencheur de la base les remplace par leur empreinte. ``existing`` ne contient que les
    valeurs déjà insérées pendant ce lancement ; l'index unique et ``_is_duplicate`` couvrent le reste.
    Lève si l'écriture échoue."""
    reason = row["dnc_reason"]
    for column, value in dnc_entries(row):
        if (column, value, reason) in existing:
            continue
        try:
            await db.table("do_not_contact").insert({column: value, "reason": reason}).execute()
        except Exception as exc:  # noqa: BLE001
            if not _is_duplicate(exc):
                raise
        existing.add((column, value, reason))


async def load_existing_dnc(db: AsyncClient) -> set[tuple[str, str, str]]:
    """Garde-fou : la liste doit être lisible avant toute suppression (sinon ``PurgeError`` ou l'erreur d'origine).
    Les colonnes contiennent des empreintes (migration 020) : on ne peut pas les comparer aux valeurs en clair, donc
    l'ensemble renvoyé est vide ; il se remplit des valeurs insérées pendant ce lancement (voir ``record_dnc``)."""
    try:
        await _fetch_all(db, "do_not_contact", "siren, siret, place_id, phone, reason")
    except Exception as exc:  # noqa: BLE001
        if is_missing_column(exc):
            raise PurgeError("Migration 010 non appliquée (colonnes siret/place_id absentes de do_not_contact) : "
                             "purge réelle refusée, aucun prospect supprimé. Appliquez database/migrations/"
                             "010_dnc_establishment_plan.sql puis relancez.") from exc
        raise
    return set()


MEDIA_PAGE = 100


async def delete_media(db: AsyncClient, business_id: str) -> int:
    """Supprime les fichiers ``site-media/<business_id>/*`` (nommage de site_media.py), liste paginée."""
    bucket = db.storage.from_(get_settings().site_media_bucket)
    names: list[str] = []
    offset = 0
    while True:
        page = await bucket.list(business_id, {"limit": MEDIA_PAGE, "offset": offset})
        names += [f["name"] for f in page if f.get("name")]
        if len(page) < MEDIA_PAGE:
            break
        offset += MEDIA_PAGE
    for i in range(0, len(names), MEDIA_PAGE):
        await bucket.remove([f"{business_id}/{n}" for n in names[i:i + MEDIA_PAGE]])
    return len(names)


async def expire_contacted(db: AsyncClient, now: datetime) -> None:
    """Rétention : les lignes CONTACTED de do_not_contact de plus de 3 ans sont supprimées (OPT_OUT conservées)."""
    cutoff = months_before(now, 12 * DNC_CONTACTED_RETENTION_YEARS)
    await db.table("do_not_contact").delete().eq("reason", "CONTACTED").lt("created_at", cutoff.isoformat()).execute()


async def purge(db: AsyncClient, now: datetime, *, apply: bool, summary: bool = False,
                max_purge: int | None = None, max_share: float | None = None,
                stats: PurgeStats | None = None) -> list[dict[str, Any]]:
    """Sélectionne puis (avec ``apply``) supprime. ``summary`` : aucun journal ne contient de donnée personnelle.
    ``max_purge`` / ``max_share`` : garde-fou massif, vérifié AVANT toute écriture (``PurgeGuardError``).
    Une ligne ``failed`` dans le résultat = vraie erreur (opposition non écrite, suppression en échec...)."""
    stats = stats if stats is not None else PurgeStats()
    targets = select_purgeable(await load_rows(db), now)
    if max_purge is not None or max_share is not None:
        stats.total_businesses = await count_businesses(db)
    if not apply:
        return targets
    if max_purge is not None or max_share is not None:
        breach = guard_breach(len(targets), stats.total_businesses, max_purge, max_share)
        if breach:
            raise PurgeGuardError(f"garde-fou massif, rien n'est supprimé : {breach}")
    existing = await load_existing_dnc(db)
    for t in targets:
        who = "un prospect" if summary else t["slug"]
        try:
            # Relecture juste avant : un STOP, un passage en essai ou une activité peuvent être arrivés entre-temps.
            fresh = select_purgeable(await load_rows(db, ids=[t["id"]]), now)
            if not fresh:
                t["error"] = "ignoré : commerce modifié depuis la sélection"
                continue
            t.update(fresh[0])  # motif recalculé sur des données fraîches
            if t["dnc_reason"] and not dnc_entries(t):
                t["error"] = f"conservé : motif {t['dnc_reason']} sans clé exploitable (SIRET/téléphone/fiche Google)"
                logger.error("%s : %s", who, t["error"])
                continue  # impossible d'écrire l'opposition : on ne supprime pas
            if t["dnc_reason"]:
                await record_dnc(db, t, existing)  # AVANT la suppression : sinon l'opposition serait perdue
            deleted = (
                await db.table("businesses").delete().eq("id", t["id"]).in_("status", list(PURGEABLE_STATUSES)).execute()
            ).data  # tables liées : ON DELETE CASCADE ; le filtre de statut protège d'un passage en essai
            if not deleted:
                t["error"] = "non supprimé (statut changé)"
                continue
            t["deleted"] = True
            try:  # médias seulement APRÈS la suppression de la ligne
                t["media_deleted"] = await delete_media(db, t["id"])
            except Exception as exc:  # noqa: BLE001 — limite : fichiers orphelins à nettoyer à la main
                logger.warning("%s : fichiers Storage non supprimés (%s)", who, type(exc).__name__ if summary else exc)
                t["media_deleted"] = 0
                stats.media_failed += 1
        except Exception as exc:  # noqa: BLE001 — on continue avec les autres commerces
            logger.error("%s : purge impossible (%s)", who, type(exc).__name__ if summary else exc)
            t["error"] = str(exc)[:200]
            t["failed"] = True  # échec fermé : l'opposition n'a pas pu être écrite OU la suppression a échoué
    try:
        await expire_contacted(db, now)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Rétention do_not_contact non appliquée (%s)", type(exc).__name__ if summary else exc)
        stats.retention_failed = True
    return targets


async def purge_quote_requests(db: AsyncClient, now: datetime, *, apply: bool) -> int:
    """Demandes de devis (tous commerces) créées il y a plus de 12 mois. Renvoie leur nombre ; ne les supprime que
    si ``apply``. Les identifiants sont lus d'abord (paginés, ordre stable), puis supprimés par lots : supprimer en
    paginant décalerait les pages."""
    cutoff = months_before(now if now.tzinfo else now.replace(tzinfo=UTC), RETENTION_MONTHS).isoformat()
    ids: list[str] = []
    start = 0
    while True:
        batch = (
            await db.table("quote_requests").select("id").lt("created_at", cutoff)
            .order("created_at").order("id").range(start, start + PAGE - 1).execute()
        ).data
        ids += [r["id"] for r in batch]
        if len(batch) < PAGE:
            break
        start += PAGE
    if apply:
        for i in range(0, len(ids), 100):  # URL courte : lots de 100
            await db.table("quote_requests").delete().in_("id", ids[i:i + 100]).execute()
    return len(ids)


async def purge_contact_requests(db: AsyncClient, now: datetime, *, apply: bool) -> int:
    """Messages du formulaire de contact de l'agence (``contact_requests``) créés il y a plus de 12 mois. Même
    logique que les devis. Table absente (migration 033 non appliquée) : 0, sans erreur."""
    cutoff = months_before(now if now.tzinfo else now.replace(tzinfo=UTC), RETENTION_MONTHS).isoformat()
    ids: list[str] = []
    start = 0
    try:
        while True:
            batch = (
                await db.table("contact_requests").select("id").lt("created_at", cutoff)
                .order("created_at").order("id").range(start, start + PAGE - 1).execute()
            ).data
            ids += [r["id"] for r in batch]
            if len(batch) < PAGE:
                break
            start += PAGE
        if apply:
            for i in range(0, len(ids), 100):
                await db.table("contact_requests").delete().in_("id", ids[i:i + 100]).execute()
    except Exception as exc:  # noqa: BLE001
        if is_missing_table(exc):
            return 0
        raise
    return len(ids)


async def count_expired_quotes(db: AsyncClient | None = None, now: datetime | None = None) -> int:
    """Nombre de demandes de devis de plus de 12 mois (pour le QG). Table absente (migration non appliquée) : 0."""
    db = db or await get_supabase()
    try:
        return await purge_quote_requests(db, now or datetime.now(UTC), apply=False)
    except Exception as exc:  # noqa: BLE001 — table absente ou illisible : ne casse pas le comptage des prospects
        logger.warning("Comptage des devis expirés impossible (%s)", exc)
        return 0


# -----------------------------------------------------------------------------
# Phase 3 : suppression des données du site 30 jours après la fin de l'essai / du contrat
# -----------------------------------------------------------------------------

PARIS = ZoneInfo("Europe/Paris")
TRIAL_SITE_DELETION_DAY = 38  # veille à J+8 (hibernation.ts) + 30 jours
CHURNED_SITE_DELETION_DAY = 30
SITE_DELETION_DAYS = {"TRIAL": TRIAL_SITE_DELETION_DAY, "CHURNED": CHURNED_SITE_DELETION_DAY}
DEFAULT_MAX_SITES = 10
SITE_TABLES = ("site_config_versions", "quote_requests", "site_visits", "site_clicks")
OPTIONAL_SITE_TABLES = ("quote_requests", "site_clicks")  # absentes tant que leur migration n'est pas appliquée
CRM_CREATED_BY = "purge_sites"
NOTE_TRIAL = "Données du site supprimées (30 jours après la fin de l'essai)"
NOTE_CHURNED = "Données du site supprimées (30 jours après la fin du contrat)"


def site_deletion_due(status: str, status_changed_at: datetime) -> datetime | None:
    """Échéance de suppression des données du site : minuit de Paris qui ouvre le jour (date de Paris de
    ``status_changed_at``) + 38 jours (TRIAL) ou + 30 jours (CHURNED). None pour tout autre statut.
    Date locale puis minuit local (changement d'heure géré), jamais +N x 24 h."""
    days = SITE_DELETION_DAYS.get(status)
    if days is None:
        return None
    moment = status_changed_at if status_changed_at.tzinfo else status_changed_at.replace(tzinfo=UTC)
    day = moment.astimezone(PARIS).date() + timedelta(days=days)
    return datetime(day.year, day.month, day.day, tzinfo=PARIS)


class SiteDeletionError(RuntimeError):
    """Une étape de suppression d'un site a échoué (reprise au prochain passage)."""


class SiteGuardError(PurgeGuardError):
    """Garde-fou : trop de sites éligibles dans un passage. Rien n'est supprimé pour cette phase."""


@dataclass
class SiteStats:
    media_deleted: int = 0


def site_due_passed(row: dict[str, Any], now: datetime) -> bool:
    """TRIAL/CHURNED dont l'échéance de suppression est atteinte (sans regarder ce qu'il reste)."""
    changed = _parse(row.get("status_changed_at"))
    if changed is None:
        return False
    due = site_deletion_due(str(row.get("status")), changed)
    return due is not None and now >= due


def site_has_remains(row: dict[str, Any]) -> bool:
    return row.get("has_config") is not None or bool(row.get("custom_domain"))


async def load_sites(db: AsyncClient, *, ids: list[str] | None = None) -> list[dict[str, Any]]:
    """Essais et anciens clients, colonnes utiles seulement (``has_config`` = indicateur de présence du site_config,
    sans charger le JSON entier)."""
    filters: dict[str, list[str]] = {"status": list(SITE_DELETION_DAYS)}
    if ids is not None:
        filters["id"] = ids
    return await _fetch_all(
        db, "businesses", "id, slug, name, status, status_changed_at, custom_domain, has_config:site_config->>theme",
        **filters)


async def _churned_with_note(db: AsyncClient, ids: list[str]) -> set[str]:
    """Parmi ``ids``, ceux qui ont déjà la note CRM de fin de contrat (marqueur « nettoyage terminé »)."""
    found: set[str] = set()
    for i in range(0, len(ids), 100):  # URL courte : lots de 100
        found.update(r["business_id"] for r in await _notes_batch(db, ids[i:i + 100]))
    return found


async def _notes_batch(db: AsyncClient, batch: list[str]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    start = 0
    while True:
        page = (
            await db.table("crm_events").select("id, business_id").eq("kind", "NOTE").eq("content", NOTE_CHURNED)
            .in_("business_id", batch).order("id").range(start, start + PAGE - 1).execute()
        ).data
        out.extend(page)
        if len(page) < PAGE:
            return out
        start += PAGE


async def select_sites(db: AsyncClient, rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """Sites à vider. TRIAL échu : toujours (le passage en DISCARDED est le marqueur de fin, donc une reprise après
    échec reste éligible). CHURNED échu : s'il reste un site_config ou un domaine, OU si la note CRM de fin de
    contrat n'existe pas encore (marqueur de fin : les anciens clients déjà nettoyés ont la note et sont ignorés)."""
    due_rows = [r for r in rows if site_due_passed(r, now)]
    bare_churned = [r["id"] for r in due_rows if r["status"] == "CHURNED" and not site_has_remains(r)]
    noted = await _churned_with_note(db, bare_churned) if bare_churned else set()
    out: list[dict[str, Any]] = []
    for row in due_rows:
        if row["status"] == "CHURNED" and not site_has_remains(row) and row["id"] in noted:
            continue
        due = site_deletion_due(str(row["status"]), _parse(row["status_changed_at"]))  # type: ignore[arg-type]
        out.append({**row, "due": due})
    return out


async def count_sites_due(db: AsyncClient | None = None, now: datetime | None = None) -> int:
    """Nombre de sites dont les données sont à supprimer (pour le QG). Lecture seule ; 0 si erreur."""
    try:
        db = db or await get_supabase()
        return len(await select_sites(db, await load_sites(db), now or datetime.now(UTC)))
    except Exception as exc:  # noqa: BLE001
        logger.warning("Comptage des sites à supprimer impossible (%s)", type(exc).__name__)
        return 0


async def _delete_site_rows(db: AsyncClient, business_id: str) -> None:
    for table in SITE_TABLES:
        try:
            await db.table(table).delete().eq("business_id", business_id).execute()
        except Exception as exc:  # noqa: BLE001
            if table in OPTIONAL_SITE_TABLES and is_missing_table(exc):
                continue  # migration non appliquée : 0 ligne
            raise


async def clear_quote_notify_email(db: AsyncClient, business_id: str, who: str) -> None:
    """Remet l'adresse de notification des devis à NULL (donnée du site). Colonne absente (migration 031) : ignoré.
    Non bloquant : le site est déjà vidé, un échec est journalisé sans l'adresse."""
    try:
        await db.table("businesses").update({"quote_notify_email": None}).eq("id", business_id).execute()
    except Exception as exc:  # noqa: BLE001
        if not is_missing_column(exc):
            logger.warning("%s : adresse de notification des devis non effacée (%s)", who, type(exc).__name__)


async def delete_site_data(db: AsyncClient, row: dict[str, Any], now: datetime, *, summary: bool,
                           stats: SiteStats) -> None:
    """Supprime les données du site d'un commerce. Ordre : relecture fraîche, VERROU (``site_config`` = NULL, filtré
    sur id + statut + status_changed_at lus : si le commerce a changé, rien n'est détruit), tables liées, médias,
    update final (custom_domain, DISCARDED pour un essai), note CRM, revalidation. Un échec entre le verrou et
    l'update final laisse le commerce éligible (essai : toujours ; ancien client : domaine présent ou note absente)
    et il est repris au passage suivant. Remplit ``row`` (deleted, error...)."""
    who = "un commerce" if summary else str(row["slug"])
    fresh_rows = await select_sites(db, await load_sites(db, ids=[row["id"]]), now)
    if not fresh_rows:
        row["error"] = "ignoré : commerce modifié depuis la sélection"
        return
    fresh = fresh_rows[0]
    guard = {"id": fresh["id"], "status": fresh["status"], "status_changed_at": fresh["status_changed_at"]}

    def update(patch: dict[str, Any]) -> Any:
        return db.table("businesses").update(patch).eq("id", guard["id"]).eq("status", guard["status"]).eq(
            "status_changed_at", guard["status_changed_at"])

    if not (await update({"site_config": None}).execute()).data:  # verrou : le statut ne change pas
        raise SiteDeletionError("statut changé")
    await _delete_site_rows(db, fresh["id"])
    media = await delete_media(db, fresh["id"])
    stats.media_deleted += media
    row["media_deleted"] = media
    patch: dict[str, Any] = {"custom_domain": None}
    is_trial = fresh["status"] == "TRIAL"
    if is_trial:
        patch["status"] = "DISCARDED"
    if not (await update(patch).execute()).data:
        raise SiteDeletionError("statut changé")
    row["deleted"] = True
    row["to_discarded"] = is_trial
    await clear_quote_notify_email(db, fresh["id"], who)
    note = NOTE_TRIAL if is_trial else NOTE_CHURNED
    try:
        await db.table("crm_events").insert(
            {"business_id": fresh["id"], "kind": "NOTE", "content": note, "created_by": CRM_CREATED_BY}).execute()
    except Exception as exc:  # noqa: BLE001
        if not is_trial:  # la note est le marqueur de fin d'un ancien client : sans elle, repris demain
            row["deleted"] = False
            raise
        logger.warning("%s : note CRM non écrite (%s)", who, type(exc).__name__ if summary else exc)
    try:
        from agents.copywriter import revalidate_site  # import tardif : chargé seulement à cette étape

        await revalidate_site(str(fresh["slug"]), fresh.get("custom_domain"))
    except Exception as exc:  # noqa: BLE001 — non bloquant : le cache expire seul
        logger.warning("%s : revalidation impossible (%s)", who, type(exc).__name__ if summary else exc)


async def purge_sites(db: AsyncClient, now: datetime, *, apply: bool, summary: bool = False,
                      max_sites: int | None = None, stats: SiteStats | None = None) -> list[dict[str, Any]]:
    """Sélectionne puis (avec ``apply``) vide les sites échus. Garde-fou vérifié AVANT toute écriture
    (``SiteGuardError``). Une ligne ``failed`` = vraie erreur."""
    stats = stats if stats is not None else SiteStats()
    targets = await select_sites(db, await load_sites(db), now)
    if not apply:
        return targets
    if max_sites is not None and len(targets) > max_sites:
        raise SiteGuardError(f"garde-fou sites, rien n'est supprimé : {len(targets)} site(s) à supprimer > "
                             f"plafond de {max_sites}")
    for t in targets:
        try:
            await delete_site_data(db, t, now, summary=summary, stats=stats)
        except Exception as exc:  # noqa: BLE001 — on continue avec les autres, reprise demain
            who = "un commerce" if summary else t["slug"]
            logger.error("%s : suppression du site impossible (%s)", who, type(exc).__name__ if summary else exc)
            t["error"] = type(exc).__name__ if summary else str(exc)[:200]
            t["failed"] = True
    return targets


def print_sites(targets: list[dict[str, Any]], args: argparse.Namespace, site_stats: SiteStats) -> int:
    """Affiche la phase 3 ; renvoie le nombre de sites en échec."""
    failed = sum(1 for t in targets if t.get("failed"))
    mode = "SUPPRIMÉS" if args.apply else "à supprimer (simulation, ajoutez --apply)"
    if args.summary:
        deleted = [t for t in targets if t.get("deleted")]
        print(f"sites {mode} : {len(deleted) if args.apply else len(targets)}")
        if args.apply:
            print(f"  dont essais passés en DISCARDED : {sum(1 for t in deleted if t.get('to_discarded'))}")
            print(f"  dont anciens clients : {sum(1 for t in deleted if not t.get('to_discarded'))}")
            print(f"  fichiers site-media supprimés : {site_stats.media_deleted}")
            print(f"  ignorés (voir journal) : {sum(1 for t in targets if t.get('error') and not t.get('failed'))}")
            print(f"  en échec : {failed}")
    else:
        print(f"{len(targets)} site(s) {mode}")
        for t in targets:
            flag = f" [{t['error']}]" if t.get("error") else ""
            print(f"  - {t['name']} ({t['slug']}, {t['status']}) échéance {t['due']:%Y-%m-%d}{flag}")
    return failed


def report_clients(outcome: tuple[list[dict[str, Any]], int] | Exception, args: argparse.Namespace) -> tuple[bool, bool]:
    """Affiche la phase 4 (anciens clients) avant les autres issues ; renvoie (échec, garde-fou atteint)."""
    from scripts.purge_clients import print_ex_clients

    if isinstance(outcome, PurgeGuardError):
        print(f"ERREUR : {outcome} (utilisez --force pour passer outre)")
        return False, True
    if isinstance(outcome, Exception):
        # Jamais le message en mode --summary : celui d'une erreur de base de données peut citer des données.
        detail = type(outcome).__name__ if args.summary else str(outcome)[:200]
        print(f"ERREUR : purge des anciens clients interrompue ({detail})")
        return True, False
    targets, commitments = outcome
    failed = print_ex_clients(targets, commitments, apply=args.apply, summary=args.summary)
    if failed:
        print(f"ERREUR : {failed} ancien(s) client(s) en échec (repris au prochain passage)")
    return bool(failed), False


def positive_share(value: str) -> float:
    share = float(value)
    if not 0 <= share <= 1:
        raise argparse.ArgumentTypeError("doit être compris entre 0 et 1")
    return share


def non_negative(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("doit être positif ou nul")
    return number


def ensure_settings_env() -> None:
    """La purge n'appelle jamais Gemini, mais ``Settings`` exige ``VITRO_GEMINI_API_KEY`` : valeur fictive (jamais
    utilisée, aucun appel réseau) posée seulement si la variable est absente, pour ne pas changer la config globale."""
    os.environ.setdefault("VITRO_GEMINI_API_KEY", "unused-by-purge")


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    for noisy in ("httpx", "httpcore", "hpack"):
        logging.getLogger(noisy).setLevel(logging.WARNING)  # INFO d'httpx imprime les URL (filtres compris)
    parser = argparse.ArgumentParser(description="Purge RGPD des prospects inactifs depuis plus de 12 mois.")
    parser.add_argument("--apply", action="store_true", help="supprime réellement (sinon : simulation)")
    parser.add_argument("--summary", action="store_true", help="n'affiche que des nombres (aucune donnée personnelle)")
    parser.add_argument("--max-purge", type=non_negative, default=DEFAULT_MAX_PURGE,
                        help=f"garde-fou : nombre maximal de prospects purgés d'un coup (défaut {DEFAULT_MAX_PURGE})")
    parser.add_argument("--max-share", type=positive_share, default=DEFAULT_MAX_SHARE,
                        help=f"garde-fou : part maximale des commerces purgée d'un coup (défaut {DEFAULT_MAX_SHARE})")
    parser.add_argument("--max-sites", type=non_negative, default=DEFAULT_MAX_SITES,
                        help=f"garde-fou : nombre maximal de sites vidés d'un coup (défaut {DEFAULT_MAX_SITES})")
    parser.add_argument("--max-clients", type=non_negative, default=10,
                        help="garde-fou : nombre maximal d'anciens clients archivés ou supprimés d'un coup (défaut 10)")
    parser.add_argument("--force", action="store_true", help="lève les garde-fous (lancement manuel délibéré)")
    args = parser.parse_args(argv)
    ensure_settings_env()
    stats = PurgeStats()
    limits: dict[str, Any] = {} if args.force else {"max_purge": args.max_purge, "max_share": args.max_share}

    site_stats = SiteStats()
    contacts: list[int] = []

    async def run_prospects() -> tuple[list[dict[str, Any]], int]:
        db, now = await get_supabase(), datetime.now(UTC)
        found = await purge(db, now, apply=args.apply, summary=args.summary, stats=stats, **limits)
        quotes = await purge_quote_requests(db, now, apply=args.apply)
        contacts.append(await purge_contact_requests(db, now, apply=args.apply))
        return found, quotes

    async def run_sites() -> list[dict[str, Any]]:
        db, now = await get_supabase(), datetime.now(UTC)
        return await purge_sites(db, now, apply=args.apply, summary=args.summary, stats=site_stats,
                                 max_sites=None if args.force else args.max_sites)

    async def run_clients() -> tuple[list[dict[str, Any]], int]:
        from scripts.purge_clients import purge_ex_clients  # import tardif : le module importe celui-ci

        db, now = await get_supabase(), datetime.now(UTC)
        return await purge_ex_clients(db, now, apply=args.apply, summary=args.summary,
                                      max_clients=None if args.force else args.max_clients)

    clients: list[tuple[list[dict[str, Any]], int] | Exception] = []

    async def run_all() -> tuple[tuple[list[dict[str, Any]], int] | Exception, list[dict[str, Any]] | Exception]:
        """Phases indépendantes (prospects + devis, sites, anciens clients) : l'erreur de l'une ne masque pas les
        autres."""
        try:
            first: tuple[list[dict[str, Any]], int] | Exception = await run_prospects()
        except Exception as exc:  # noqa: BLE001
            first = exc
        try:
            second: list[dict[str, Any]] | Exception = await run_sites()
        except Exception as exc:  # noqa: BLE001
            second = exc
        try:
            clients.append(await run_clients())
        except Exception as exc:  # noqa: BLE001
            clients.append(exc)
        return first, second

    first, second = asyncio.run(run_all())
    clients_failed, clients_guard = report_clients(clients[0], args)
    guard_hit = clients_guard
    for outcome in (first, second):
        if isinstance(outcome, PurgeGuardError):
            print(f"ERREUR : {outcome} (utilisez --force pour passer outre)")
            guard_hit = True
    for outcome in (first, second):
        if isinstance(outcome, Exception) and not isinstance(outcome, PurgeGuardError):
            if outcome is first and not isinstance(second, Exception):
                print_sites(second, args, site_stats)  # le résultat de la phase 3 est journalisé avant de lever
            if isinstance(outcome, PurgeError):
                raise SystemExit(f"ERREUR : {outcome}") from outcome
            # Pas de traceback en mode --summary : le message d'une exception de base de données peut citer des données.
            if args.summary:
                raise SystemExit(f"ERREUR : purge interrompue ({type(outcome).__name__})") from None
            raise outcome
    if isinstance(first, Exception):  # garde-fou prospects : la phase sites rapporte quand même son résultat
        if not isinstance(second, Exception):
            print_sites(second, args, site_stats)
        raise SystemExit(EXIT_GUARD)
    targets, quotes = first
    mode = "SUPPRIMÉS" if args.apply else "à supprimer (simulation, ajoutez --apply)"
    warning = (guard_breach(len(targets), stats.total_businesses, args.max_purge, args.max_share)
               if not args.apply and not args.force else None)
    if warning:
        print(f"AVERTISSEMENT : --apply serait refusé par le garde-fou massif ({warning}).")
    failed = sum(1 for t in targets if t.get("failed"))
    if args.summary:
        deleted = sum(1 for t in targets if t.get("deleted"))
        print(f"prospects {mode} : {deleted if args.apply else len(targets)}")
        print(f"  dont opposition (OPT_OUT) conservée dans do_not_contact : {sum(t['dnc_reason'] == 'OPT_OUT' for t in targets)}")
        print(f"  dont contacté (CONTACTED) conservé dans do_not_contact : {sum(t['dnc_reason'] == 'CONTACTED' for t in targets)}")
        if args.apply:
            print(f"  fichiers site-media supprimés : {sum(t.get('media_deleted', 0) for t in targets)}")
            print(f"  conservés ou ignorés (voir journal) : {sum(1 for t in targets if t.get('error') and not t.get('failed'))}")
            print(f"  en échec : {failed}")
            print(f"  fichiers site-media non supprimés (prospects) : {stats.media_failed}")
        print(f"demandes de devis de plus de {RETENTION_MONTHS} mois {mode} : {quotes}")
        print(f"messages de contact de plus de {RETENTION_MONTHS} mois {mode} : {contacts[0] if contacts else 0}")
    else:
        print(f"{len(targets)} prospect(s) {mode}")
        for t in targets:
            keep = f" -> do_not_contact {t['dnc_reason']}" if t["dnc_reason"] else ""
            flag = f" [{t['error']}]" if t.get("error") else ""
            print(f"  - {t['name']} ({t['slug']}, {t['status']}) dernière activité {t['last_activity']:%Y-%m-%d}{keep}{flag}")
        print(f"{quotes} demande(s) de devis de plus de {RETENTION_MONTHS} mois {mode}")
        print(f"{contacts[0] if contacts else 0} message(s) de contact de plus de {RETENTION_MONTHS} mois {mode}")
    sites_failed = 0
    if not isinstance(second, Exception):
        sites_failed = print_sites(second, args, site_stats)
    prospects_failed = bool(failed or (args.apply and (stats.retention_failed or stats.media_failed)))
    if prospects_failed:
        print(f"ERREUR : {failed} prospect(s) en échec"
              + (", rétention do_not_contact non appliquée" if stats.retention_failed else "")
              + (f", fichiers site-media orphelins pour {stats.media_failed} prospect(s)" if stats.media_failed else ""))
    if sites_failed:
        print(f"ERREUR : {sites_failed} site(s) en échec (repris au prochain passage)")
    if prospects_failed or sites_failed or clients_failed:
        raise SystemExit(EXIT_FAILURE)
    if guard_hit:
        raise SystemExit(EXIT_GUARD)


if __name__ == "__main__":
    main()
