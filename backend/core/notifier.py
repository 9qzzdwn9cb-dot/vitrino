"""Détection des événements à notifier (démo ouverte, demande de devis) et envoi Web Push.

Curseur en mémoire initialisé au démarrage : aucune rafale après un redémarrage. Les notifications ne contiennent
aucune donnée personnelle du demandeur (ni nom, ni téléphone, ni e-mail, ni message).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from core.budget import BudgetSettings, alert_to_send, month_key, start_of_month_paris
from core.budget_repo import BudgetStore, SupabaseBudgetStore
from core.commitments import SHORT_LABELS, overdue_due, warn_due
from core.commitments_repo import CommitmentsStore, SupabaseCommitmentsStore
from core.config import get_settings
from core.custom_hostnames import saas_client, sweep_orphans
from core.database import fetch_all
from core.jobs import SupabaseJobStore
from core.obligations import ObligationsView, compute, digest
from core.obligations_repo import ObligationsStore, SupabaseObligationsStore
from core.push import PushStore
from core.quote_mailer import mailer_available, notify_quotes_once
from integrations.webpush import PushPayload, broadcast, push_available

logger = logging.getLogger("vitro.notifier")

PARIS = ZoneInfo("Europe/Paris")
# Prospection et essai seulement : les clients (ACTIVE/PAST_DUE) généreraient trop de bruit.
DEMO_STATUSES = ("GENERATED", "READY_TO_SEND", "TRIAL")
MAX_SEEN = 5000
MAX_BACKOFF_SECONDS = 600.0
# Marge de recouvrement entre deux passes (décalage d'horloge app / base, transactions en cours) :
# les doublons qu'elle crée sont filtrés par _seen_demos et _seen_quotes.
OVERLAP = timedelta(seconds=30)
MAX_SEEN_QUOTES = 2000
OPT_OUT_CREATED_BY = "opt_out_page"  # posé par la RPC record_opt_out (migration 019)
DIGEST_HOUR_PARIS = 9  # résumé des obligations : une fois par jour de Paris, à partir de 9 h
BUDGET_CHECK_SECONDS = 600  # lecture du budget : au plus une fois par 10 minutes
COMMITMENT_CHECK_SECONDS = 300  # lecture des délais promis : au plus une fois par 5 minutes
ID_BATCH = 100  # identifiants par requête .in_() (longueur d'URL PostgREST)

_DAYS = ("lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim.")
Sender = Callable[[PushPayload], Awaitable[Any]]


def _clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


HOSTNAME_SWEEP_EVERY = timedelta(hours=24)
HOSTNAME_SWEEP_FIRST_DELAY = timedelta(minutes=15)  # pas au démarrage : chaque déploiement relancerait un passage
HOSTNAME_SWEEP_TIMEOUT_SECONDS = 60  # plafond : les notifications ne doivent jamais attendre Cloudflare plus longtemps

class Notifier:
    def __init__(
        self,
        db: Any,
        store: PushStore,
        sender: Sender | None = None,
        obligations: ObligationsStore | None = None,
        budget: BudgetStore | None = None,
        commitments: CommitmentsStore | None = None,
        spent_since: Callable[[datetime], Awaitable[float]] | None = None,
    ) -> None:
        self._db = db
        self._budget: BudgetStore = budget or SupabaseBudgetStore(db)
        self._spent_since = spent_since or SupabaseJobStore(db).spent_since
        self._budget_checked: datetime | None = None
        self._commitments: CommitmentsStore = commitments or SupabaseCommitmentsStore(db)
        self._commitments_checked: datetime | None = None
        self._obligations: ObligationsStore = obligations or SupabaseObligationsStore(db)
        self._digest_day: date | None = None  # jour de Paris déjà traité par ce processus
        self._store = store
        self._sender: Sender = sender or (lambda p: broadcast(store, p))
        self._cursor: datetime = datetime.now(UTC)
        self._day: date = datetime.now(PARIS).date()
        self._seen_demos: set[str] = set()
        self._seen_quotes: dict[str, datetime] = {}
        self._seen_opt_outs: dict[str, datetime] = {}
        self._hostnames_swept: datetime = datetime.now(UTC) - HOSTNAME_SWEEP_EVERY + HOSTNAME_SWEEP_FIRST_DELAY

    @property
    def cursor(self) -> datetime:
        return self._cursor

    def _roll_day(self, now: datetime) -> None:
        today = now.astimezone(PARIS).date()
        if today != self._day:
            self._day = today
            self._seen_demos.clear()

    async def _business_names(self, ids: set[str], statuses: tuple[str, ...] | None) -> dict[str, str]:
        if not ids:
            return {}
        ordered = sorted(ids)
        names: dict[str, str] = {}
        for i in range(0, len(ordered), ID_BATCH):
            query = self._db.table("businesses").select("id,name,status").in_("id", ordered[i : i + ID_BATCH])
            if statuses:
                query = query.in_("status", list(statuses))
            for r in await fetch_all(query, "id"):
                names[r["id"]] = r["name"]
        return names

    async def _obligations_digest(self, now: datetime) -> int:
        """Résumé quotidien des obligations. Ne lève jamais ; ne marque le jour qu'au moment d'envoyer."""
        local = now.astimezone(PARIS)
        if local.hour < DIGEST_HOUR_PARIS or self._digest_day == local.date():
            return 0
        try:
            settings = await self._obligations.get_settings()
            events = await self._obligations.list_events()
            view: ObligationsView = compute(local.date(), settings, events)
            payload = digest(view)
            if payload is None:
                self._digest_day = local.date()  # rien aujourd'hui : échéances au jour près, inutile de relire chaque minute
                return 0
            if not await self._obligations.try_mark_digest(local.date()):
                self._digest_day = local.date()  # déjà envoyé (avant un redémarrage)
                return 0
            self._digest_day = local.date()
            await self._sender(payload)
            return 1
        except Exception:  # noqa: BLE001 - jamais bloquant pour les autres notifications
            logger.warning("Notifier : résumé des obligations en échec", exc_info=True)
            return 0

    async def _budget_alert(self, now: datetime) -> int:
        """Alerte 50 / 80 / 100 % du budget mensuel. Ne lève jamais ; au plus une lecture par 10 minutes."""
        last = self._budget_checked
        if last is not None and timedelta(0) <= now - last < timedelta(seconds=BUDGET_CHECK_SECONDS):
            return 0
        self._budget_checked = now
        try:
            settings: BudgetSettings = await self._budget.get_settings()
            spent = await self._spent_since(start_of_month_paris(now))
            percent = alert_to_send(spent, settings, now)
            if percent is None or not await self._budget.try_mark_alert(month_key(now), percent):
                return 0
            budget = float(settings.monthly_budget_usd)
            body = f"{spent:.2f} $ sur {budget:.2f} $"
            if percent == 100 and settings.block_at_limit:
                body += " — nouvelles missions bloquées"
            await self._sender(PushPayload(title=f"Budget API : {percent} % du mois", body=body, url="/finances"))
            return 1
        except Exception:  # noqa: BLE001 - jamais bloquant pour les autres notifications
            logger.warning("Notifier : alerte de budget en échec", exc_info=True)
            return 0

    async def _commitment_alerts(self, now: datetime) -> int:
        """Délais promis : alerte 24 h avant l'échéance, puis à l'échéance. Ne lève jamais ; au plus une lecture par 5 min.

        Le marqueur est posé AVANT l'envoi (UPDATE conditionnel) : une seule notification, même avec deux backends.
        Aucune donnée de la note dans la notification.
        """
        last = self._commitments_checked
        if last is not None and timedelta(0) <= now - last < timedelta(seconds=COMMITMENT_CHECK_SECONDS):
            return 0
        self._commitments_checked = now
        sent = 0
        try:
            for c in await self._commitments.list_open():
                try:
                    if overdue_due(c, now):
                        if not await self._commitments.try_mark_overdue(c.id, now):
                            continue
                        title = "Délai dépassé"
                    elif warn_due(c, now):
                        if not await self._commitments.try_mark_warned(c.id, now):
                            continue
                        due = c.due_at.astimezone(PARIS)
                        title = f"À traiter avant {_DAYS[due.weekday()]} {due:%d/%m %H:%M}"
                    else:
                        continue
                    label = SHORT_LABELS[c.kind]
                    body = f"{label} — {c.business_name}" if c.business_name else label
                    url = f"/commerces/{c.business_id}" if c.business_id else "/obligations"
                    await self._sender(PushPayload(title=title, body=_clip(body, 160), url=url))
                    sent += 1
                except Exception:  # noqa: BLE001 - un engagement en échec n'empêche pas les suivants
                    logger.warning("Notifier : alerte de délai en échec", exc_info=True)
        except Exception:  # noqa: BLE001 - jamais bloquant pour les autres notifications
            logger.warning("Notifier : lecture des délais en échec", exc_info=True)
        return sent

    async def _quote_emails(self, now: datetime) -> None:
        """E-mail au commerçant pour les nouvelles demandes de devis. Ne lève jamais."""
        try:
            await notify_quotes_once(self._db, now)
        except Exception as exc:  # noqa: BLE001 - jamais bloquant ; pas de trace : elle pourrait citer des données
            logger.warning("Notifier : e-mails des devis en échec (%s)", type(exc).__name__)

    async def _sweep_hostnames(self, now: datetime) -> None:
        """Une fois par jour : supprime chez Cloudflare les certificats de domaines qui ne servent plus. Ne lève jamais."""
        if now - self._hostnames_swept < HOSTNAME_SWEEP_EVERY:
            return
        self._hostnames_swept = now  # même en échec : on ne martèle pas Cloudflare, nouvel essai demain
        settings = get_settings()
        reserved = (settings.preview_base_domain, settings.effective_marketing_domain)
        try:
            async with asyncio.timeout(HOSTNAME_SWEEP_TIMEOUT_SECONDS), httpx.AsyncClient() as http:
                saas = saas_client(http, settings)
                if saas is not None:
                    await sweep_orphans(self._db, saas, now, reserved=reserved)
        except Exception as exc:  # noqa: BLE001 - jamais bloquant pour les autres notifications
            logger.warning("Notifier : nettoyage des certificats en échec (%s)", type(exc).__name__)

    async def poll_once(self, now: datetime | None = None) -> int:
        """Une passe : retourne le nombre de notifications envoyées. Le curseur n'avance qu'après succès de la lecture."""
        now = now or datetime.now(UTC)
        self._roll_day(now)
        await self._quote_emails(now)  # indépendant du Web Push : même sans appareil abonné
        await self._sweep_hostnames(now)
        if not await self._store.list_all():
            self._cursor = now  # personne à notifier : on n'accumule rien
            return 0
        digest_sent = await self._obligations_digest(now)
        budget_sent = await self._budget_alert(now)
        commitments_sent = await self._commitment_alerts(now)
        since = (self._cursor - OVERLAP).isoformat()
        until = now.isoformat()
        visits = await fetch_all(
            self._db.table("site_visits").select("business_id,visits,last_at,day").gt("last_at", since).lte("last_at", until),
            "last_at",
            "business_id",
        )
        quotes = await fetch_all(
            self._db.table("quote_requests").select("id,business_id,created_at").gt("created_at", since).lte("created_at", until),
            "created_at",
            "id",
        )
        try:  # la détection des oppositions ne doit jamais bloquer les autres notifications
            opt_outs = await fetch_all(
                self._db.table("crm_events")
                .select("id,business_id,created_at")
                .eq("created_by", OPT_OUT_CREATED_BY)
                .gt("created_at", since)
                .lte("created_at", until),
                "created_at",
                "id",
            )
        except Exception:  # noqa: BLE001
            logger.warning("Notifier : lecture des oppositions en échec", exc_info=True)
            opt_outs = []
        payloads: list[PushPayload] = []

        fresh = {v["business_id"] for v in visits} - self._seen_demos
        today = self._day.isoformat()
        if fresh:
            names = await self._business_names(fresh, DEMO_STATUSES)
            today_visits: dict[str, int] = {}
            for v in visits:
                if v["day"] == today:
                    today_visits[v["business_id"]] = int(v["visits"])
            for bid in sorted(fresh):
                if bid not in names:
                    continue
                n = today_visits.get(bid, 1)
                payloads.append(
                    PushPayload(
                        title=_clip(f"Démo ouverte : {names[bid]}", 120),
                        body=f"{n} visite{'s' if n > 1 else ''} aujourd'hui",
                        url=f"/commerces/{bid}",
                    )
                )
                if len(self._seen_demos) < MAX_SEEN:
                    self._seen_demos.add(bid)

        # Fenêtres recouvrantes : un devis n'est notifié qu'une fois (mémoire bornée, purgée hors fenêtre).
        horizon = now - 2 * OVERLAP
        self._seen_quotes = {k: t for k, t in self._seen_quotes.items() if t > horizon}
        quotes = [q for q in quotes if q["id"] not in self._seen_quotes]
        if quotes:
            names = await self._business_names({q["business_id"] for q in quotes}, None)
            for q in quotes:
                name = names.get(q["business_id"])
                if name is None:
                    continue
                if len(self._seen_quotes) < MAX_SEEN_QUOTES:
                    self._seen_quotes[q["id"]] = now
                payloads.append(
                    PushPayload(
                        title=_clip(f"Demande de devis : {name}", 120),
                        body="Nouvelle demande à traiter",
                        url=f"/commerces/{q['business_id']}#devis",
                    )
                )

        self._seen_opt_outs = {k: t for k, t in self._seen_opt_outs.items() if t > horizon}
        opt_outs = [e for e in opt_outs if e["id"] not in self._seen_opt_outs]
        if opt_outs:
            try:
                names = await self._business_names({e["business_id"] for e in opt_outs}, None)
            except Exception:  # noqa: BLE001
                logger.warning("Notifier : lecture des commerces (oppositions) en échec", exc_info=True)
                names = {}
                opt_outs = []  # non marquées vues : reprises à la passe suivante tant qu'elles sont dans la fenêtre
            for e in opt_outs:
                if len(self._seen_opt_outs) < MAX_SEEN_QUOTES:
                    self._seen_opt_outs[e["id"]] = now
                name = names.get(e["business_id"], "Un commerce")
                payloads.append(
                    PushPayload(
                        title="Opposition reçue",
                        body=_clip(f"{name} ne veut plus être contacté. Démo retirée.", 160),
                        url=f"/commerces/{e['business_id']}",
                    )
                )

        self._cursor = now
        sent = digest_sent + budget_sent + commitments_sent
        for payload in payloads:  # un échec d'envoi n'empêche pas les suivants (au plus une tentative)
            try:
                await self._sender(payload)
                sent += 1
            except Exception:  # noqa: BLE001
                logger.warning("Notifier : envoi en échec", exc_info=True)
        return sent

    async def run(self, interval: float) -> None:
        failures = 0
        while True:
            try:
                await self.poll_once()
                failures = 0
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - la boucle ne s'arrête jamais
                failures += 1
                logger.warning("Notifier : passe en échec (%s de suite)", failures, exc_info=True)
            delay = min(interval * (2 ** min(failures, 5)), MAX_BACKOFF_SECONDS) if failures else interval
            await asyncio.sleep(delay)


def start_notifier(db: Any, store: PushStore) -> asyncio.Task[None] | None:
    """Démarre la tâche de fond si Web Push est configuré ; sinon journal unique et ``None``."""
    settings = get_settings()
    if not push_available(settings) and not mailer_available(settings) and not settings.custom_hostnames_enabled:
        return None
    return asyncio.create_task(Notifier(db, store).run(float(settings.push_poll_seconds)), name="push-notifier")


async def stop_notifier(task: asyncio.Task[None] | None) -> None:
    if task is None:
        return
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task
