"""Purge RGPD des anciens clients et des engagements clos (registre RGPD, fiches 3 et 6 ; décision du 09/12/2026).

Point de départ : la fin du contrat, c'est-à-dire la date du passage en ``CHURNED`` (``status_changed_at``). Un
ancien client qui se réabonne sort de ``CHURNED`` et n'est plus concerné.

- **3 ans après** : archive de preuve. Sont supprimés les relances, les faits mémorisés, les tâches d'agents, les
  rapports mensuels, les demandes d'avis et les liens de gestion, ainsi que le nom du contact, le meilleur moment
  pour appeler et les étiquettes. Restent la fiche (nom, SIRET, identifiant Stripe), l'historique des statuts, le
  journal CRM et les messages : ce qui prouve la relation. Une note CRM marque la fin de l'archivage.
- **5 ans après** : la fiche est supprimée, avec ses tables liées (suppression en cascade). Ses demandes de droits
  sont d'abord détachées (nom du commerce gardé dans la note, migration 032). Les factures restent dans Stripe.
- **Engagements clos** : demandes de droits et violations supprimées 5 ans après leur clôture (``done_at``).

Garde-fous : plus de ``max_clients`` (10) anciens clients, ou plus de 50 engagements clos, à traiter d'un coup ->
rien n'est fait (``--force`` lève les deux).
Aucun journal en mode ``summary`` ne contient de donnée personnelle.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from supabase import AsyncClient

from core.dnc import is_missing_table
from scripts.purge_prospects import PAGE, PurgeGuardError, _fetch_all, _parse, delete_media, months_before

logger = logging.getLogger("vitro.purge")

ARCHIVE_YEARS = 3
DELETE_YEARS = 5
CLOSED_COMMITMENT_YEARS = 5
DEFAULT_MAX_CLIENTS = 10
DEFAULT_MAX_CLOSED = 50
CLOSED_COMMITMENT_KINDS = ("RIGHTS_REQUEST", "DATA_BREACH")
ARCHIVE_TABLES = ("follow_ups", "client_facts", "agent_tasks", "monthly_reports", "referral_requests",
                  "merchant_links")
OPTIONAL_ARCHIVE_TABLES = ("monthly_reports", "referral_requests", "merchant_links")  # selon les migrations
CRM_CREATED_BY = "purge_clients"
NOTE_ARCHIVED = "Archive de preuve : données de prospection supprimées (3 ans après la fin du contrat)"
RIGHTS_PREFIX = "Commerce supprimé : "
NOTE_MAX = 500


class ClientGuardError(PurgeGuardError):
    """Garde-fou : trop d'anciens clients à traiter dans un passage. Rien n'est fait pour cette phase."""


class ClientPurgeError(RuntimeError):
    """Une étape a échoué pour un ancien client (reprise au prochain passage)."""


def client_action(row: dict[str, Any], now: datetime) -> str | None:
    """``"delete"`` (5 ans révolus), ``"archive"`` (3 ans révolus) ou None, d'après ``status_changed_at``."""
    if row.get("status") != "CHURNED":
        return None
    ended = _parse(row.get("status_changed_at"))
    if ended is None:
        return None
    if ended <= months_before(now, 12 * DELETE_YEARS):
        return "delete"
    if ended <= months_before(now, 12 * ARCHIVE_YEARS):
        return "archive"
    return None


async def load_ex_clients(db: AsyncClient, *, ids: list[str] | None = None) -> list[dict[str, Any]]:
    filters: dict[str, list[str]] = {"status": ["CHURNED"]}
    if ids is not None:
        filters["id"] = ids
    return await _fetch_all(db, "businesses", "id, slug, name, status, status_changed_at", **filters)


async def _archived(db: AsyncClient, ended: dict[str, datetime]) -> set[str]:
    """Parmi les commerces de ``ended`` (id -> fin du contrat), ceux qui ont une note d'archivage écrite APRÈS cette
    fin : un client archivé, revenu puis reparti, doit être archivé de nouveau."""
    ids = sorted(ended)
    found: set[str] = set()
    for i in range(0, len(ids), 100):  # URL courte : lots de 100
        start = 0
        while True:
            page = (
                await db.table("crm_events").select("id, business_id, created_at").eq("kind", "NOTE")
                .eq("content", NOTE_ARCHIVED).in_("business_id", ids[i:i + 100]).order("id")
                .range(start, start + PAGE - 1).execute()
            ).data
            for r in page:
                written = _parse(r.get("created_at"))
                if written is not None and written >= ended[r["business_id"]]:
                    found.add(r["business_id"])
            if len(page) < PAGE:
                break
            start += PAGE
    return found


async def select_ex_clients(db: AsyncClient, rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """Anciens clients à archiver (3 ans, pas encore archivés) ou à supprimer (5 ans)."""
    tagged = [{**r, "action": client_action(r, now)} for r in rows]
    to_archive = {r["id"]: _parse(r["status_changed_at"]) for r in tagged if r["action"] == "archive"}
    done = await _archived(db, {k: v for k, v in to_archive.items() if v is not None}) if to_archive else set()
    return [r for r in tagged if r["action"] == "delete" or (r["action"] == "archive" and r["id"] not in done)]


async def _fresh(db: AsyncClient, row: dict[str, Any], now: datetime) -> dict[str, Any] | None:
    """Relecture juste avant d'écrire : même action qu'à la sélection, sinon None."""
    fresh = await select_ex_clients(db, await load_ex_clients(db, ids=[row["id"]]), now)
    return fresh[0] if fresh and fresh[0]["action"] == row["action"] else None


def _guarded(db: AsyncClient, query: Any, fresh: dict[str, Any]) -> Any:
    """Filtre sur l'état relu : si le statut ou sa date ont changé entre-temps, la requête ne touche rien."""
    return query.eq("id", fresh["id"]).eq("status", "CHURNED").eq("status_changed_at", fresh["status_changed_at"])


async def archive_ex_client(db: AsyncClient, row: dict[str, Any], now: datetime) -> None:
    """3 ans : supprime les données de prospection, garde la preuve. La note CRM est écrite en dernier : un échec
    avant elle laisse le commerce éligible, repris au passage suivant (chaque étape peut être rejouée). Le contrôle
    de statut précède l'écriture de quelques millisecondes : un réabonnement exactement dans cet intervalle n'est pas
    couvert (risque accepté : seules des données de prospection d'un client parti depuis 3 ans seraient perdues)."""
    fresh = await _fresh(db, row, now)
    if fresh is None:
        row["error"] = "ignoré : commerce modifié depuis la sélection"
        return
    patch = {"contact_name": None, "best_time": None, "tags": []}
    if not (await _guarded(db, db.table("businesses").update(patch), fresh).execute()).data:
        raise ClientPurgeError("statut changé")
    for table in ARCHIVE_TABLES:
        try:
            await db.table(table).delete().eq("business_id", fresh["id"]).execute()
        except Exception as exc:  # noqa: BLE001
            if table in OPTIONAL_ARCHIVE_TABLES and is_missing_table(exc):
                continue  # migration non appliquée : 0 ligne
            raise
    await db.table("crm_events").insert(
        {"business_id": fresh["id"], "kind": "NOTE", "content": NOTE_ARCHIVED, "created_by": CRM_CREATED_BY}).execute()
    row["archived"] = True


def rights_note(business_name: str, note: str | None) -> str:
    """Même texte que le déclencheur de la migration 032 (nom du commerce en tête, 500 caractères au plus)."""
    return (RIGHTS_PREFIX + business_name + (f" — {note}" if note else ""))[:NOTE_MAX]


async def delete_ex_client(db: AsyncClient, row: dict[str, Any], now: datetime) -> None:
    """5 ans : détache les demandes de droits (preuve gardée 5 ans après la réponse), puis supprime la fiche.
    Sans la migration 032, le détachement est refusé par la base : rien n'est supprimé (échec fermé)."""
    fresh = await _fresh(db, row, now)
    if fresh is None:
        row["error"] = "ignoré : commerce modifié depuis la sélection"
        return
    # Verrou : la fiche est marquée par une écriture gardée (updated_at) avant tout effet ; si le statut a changé
    # depuis la relecture, rien n'est détaché ni supprimé.
    if not (await _guarded(db, db.table("businesses").update({"updated_at": now.isoformat()}), fresh).execute()).data:
        raise ClientPurgeError("statut changé")
    rights = (
        await db.table("commitments").select("id, note").eq("business_id", fresh["id"]).eq("kind", "RIGHTS_REQUEST")
        .order("id").execute()
    ).data
    for r in rights:
        await db.table("commitments").update(
            {"business_id": None, "message_id": None, "note": rights_note(str(fresh["name"]), r.get("note"))}
        ).eq("id", r["id"]).execute()
    row["rights_kept"] = len(rights)
    row["media_deleted"] = await delete_media(db, fresh["id"])  # normalement déjà vide (site supprimé à J+30)
    if not (await _guarded(db, db.table("businesses").delete(), fresh).execute()).data:
        raise ClientPurgeError("statut changé")
    row["deleted"] = True


async def purge_closed_commitments(db: AsyncClient, now: datetime, *, apply: bool,
                                   max_closed: int | None = DEFAULT_MAX_CLOSED) -> int:
    """Demandes de droits et violations closes depuis plus de 5 ans : nombre trouvé (supprimées avec ``apply``)."""
    cutoff = months_before(now, 12 * CLOSED_COMMITMENT_YEARS).isoformat()
    ids: list[str] = []
    start = 0
    while True:
        page = (
            await db.table("commitments").select("id").in_("kind", list(CLOSED_COMMITMENT_KINDS))
            .lt("done_at", cutoff).order("id").range(start, start + PAGE - 1).execute()
        ).data
        ids += [r["id"] for r in page]
        if len(page) < PAGE:
            break
        start += PAGE
    if apply and max_closed is not None and len(ids) > max_closed:
        raise ClientGuardError(f"garde-fou engagements clos, rien n'est supprimé : {len(ids)} > plafond de {max_closed}")
    if apply:
        for i in range(0, len(ids), 100):
            await db.table("commitments").delete().in_("id", ids[i:i + 100]).execute()
    return len(ids)


async def purge_ex_clients(db: AsyncClient, now: datetime, *, apply: bool, summary: bool = False,
                           max_clients: int | None = None) -> tuple[list[dict[str, Any]], int]:
    """Phase 4 : anciens clients, puis engagements clos. Garde-fou vérifié AVANT toute écriture."""
    targets = await select_ex_clients(db, await load_ex_clients(db), now)
    if apply and max_clients is not None and len(targets) > max_clients:
        raise ClientGuardError(f"garde-fou anciens clients, rien n'est fait : {len(targets)} ancien(s) client(s) "
                               f"à traiter > plafond de {max_clients}")
    if apply:
        for t in targets:
            try:
                if t["action"] == "delete":
                    await delete_ex_client(db, t, now)
                else:
                    await archive_ex_client(db, t, now)
            except Exception as exc:  # noqa: BLE001 — on continue avec les autres, reprise demain
                who = "un ancien client" if summary else t["slug"]
                logger.error("%s : purge impossible (%s)", who, type(exc).__name__ if summary else exc)
                t["error"] = type(exc).__name__ if summary else str(exc)[:200]
                t["failed"] = True
    max_closed = None if max_clients is None else DEFAULT_MAX_CLOSED  # --force lève aussi ce plafond
    return targets, await purge_closed_commitments(db, now, apply=apply, max_closed=max_closed)


def print_ex_clients(targets: list[dict[str, Any]], commitments: int, *, apply: bool, summary: bool) -> int:
    """Affiche la phase 4 ; renvoie le nombre d'anciens clients en échec."""
    failed = sum(1 for t in targets if t.get("failed"))
    mode = "traités" if apply else "à traiter (simulation, ajoutez --apply)"
    archive = [t for t in targets if t["action"] == "archive"]
    delete = [t for t in targets if t["action"] == "delete"]
    if summary:
        if apply:
            print(f"anciens clients archivés (3 ans) : {sum(1 for t in archive if t.get('archived'))}")
            print(f"anciens clients supprimés (5 ans) : {sum(1 for t in delete if t.get('deleted'))}")
            print(f"  demandes de droits conservées sans fiche : {sum(t.get('rights_kept', 0) for t in delete)}")
            print(f"  ignorés (voir journal) : {sum(1 for t in targets if t.get('error') and not t.get('failed'))}")
            print(f"  en échec : {failed}")
        else:
            print(f"anciens clients {mode} : {len(archive)} à archiver, {len(delete)} à supprimer")
    else:
        print(f"{len(targets)} ancien(s) client(s) {mode}")
        for t in targets:
            flag = f" [{t['error']}]" if t.get("error") else ""
            verb = "suppression" if t["action"] == "delete" else "archivage"
            print(f"  - {t['name']} ({t['slug']}) {verb}, fin du contrat {_parse(t['status_changed_at']):%Y-%m-%d}{flag}")
    found = "supprimés" if apply else "à supprimer (simulation)"
    print(f"engagements clos depuis plus de {CLOSED_COMMITMENT_YEARS} ans {found} : {commitments}")
    return failed
