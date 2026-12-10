"""Étape 65 : calendrier des obligations (calcul pur, résumé, marqueur, notifier, routes). Aucun accès réseau."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest

from core.config import get_settings
from core.notifier import Notifier
from core.obligations import (
    DIGEST_KIND,
    ObligationEvent,
    ObligationItem,
    ObligationSettings,
    compute,
    digest,
    due_period_exists,
)
from core.obligations_repo import SupabaseObligationsStore
from integrations.webpush import PushPayload
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore
from tests.test_push import FakeDb, FakeStore, stored

TODAY = date(2026, 12, 1)


def settings(created: date | None = None, per: str = "QUARTERLY", domain: date | None = None) -> ObligationSettings:
    return ObligationSettings(company_created_on=created, urssaf_periodicity=per, domain_renewal_on=domain)  # type: ignore[arg-type]


def ev(kind: str, period: str, done: date = date(2026, 11, 1), amount: int | None = None) -> ObligationEvent:
    return ObligationEvent(kind=kind, period=period, done_on=done, amount_cents=amount)


def items(view: Any, kind: str) -> dict[str, ObligationItem]:
    return {i.period: i for i in view.items if i.kind == kind}


@pytest.mark.parametrize(
    ("created", "period", "due"),
    [
        (date(2026, 2, 10), "2026-T2", date(2026, 7, 31)),
        (date(2026, 5, 10), "2026-T3", date(2026, 10, 31)),
        (date(2026, 8, 10), "2026-T4", date(2027, 1, 31)),
        (date(2026, 11, 10), "2027-T1", date(2027, 4, 30)),
    ],
)
def test_urssaf_quarterly_first_declaration(created: date, period: str, due: date) -> None:
    got = items(compute(created, settings(created), []), "urssaf")
    first = min(got.values(), key=lambda i: i.due_on)  # type: ignore[arg-type,return-value]
    assert first.period == period and first.due_on == due
    assert first.certainty == "medium" and first.needs_amount
    assert all(i.certainty == "high" for i in got.values() if i.period != period)
    # Aucune période antérieure à la première.
    assert all(i.due_on >= due for i in got.values())  # type: ignore[operator]
    assert "0 €" in first.detail and "Date nominale" in first.detail


def test_urssaf_quarterly_dates_and_year_end() -> None:
    got = items(compute(TODAY, settings(date(2025, 1, 15)), []), "urssaf")
    assert got["2026-T4"].due_on == date(2027, 1, 31)
    assert got["2027-T1"].due_on == date(2027, 4, 30)
    assert got["2027-T2"].due_on == date(2027, 7, 31)
    assert got["2027-T3"].due_on == date(2027, 10, 31)
    assert got["2026-T1"].state == "overdue" and got["2026-T4"].state == "upcoming"


def test_urssaf_monthly_first_after_90_days_and_month_ends() -> None:
    created = date(2026, 1, 10)  # +90 j = 10/04 -> première échéance >= : 30/04 (période mars)
    got = items(compute(TODAY, settings(created, "MONTHLY"), []), "urssaf")
    assert min(i.due_on for i in got.values()) == date(2026, 4, 30)  # type: ignore[type-var]
    assert got["2026-03"].due_on == date(2026, 4, 30) and "2026-02" not in got
    assert got["2026-12"].due_on == date(2027, 1, 31)
    assert got["2027-01"].due_on == date(2027, 2, 28)
    assert all(i.certainty == "medium" for i in got.values())
    assert "à confirmer" in got["2026-12"].detail


def test_leap_year_month_end() -> None:
    got = items(compute(date(2027, 12, 1), settings(date(2027, 1, 5), "MONTHLY"), []), "urssaf")
    assert got["2027-12"].due_on == date(2028, 1, 31)
    assert got["2028-01"].due_on == date(2028, 2, 29)


def test_cfe_and_income_tax() -> None:
    view = compute(TODAY, settings(date(2026, 3, 1)), [])
    decl = items(view, "cfe_declaration")
    assert list(decl) == ["2026"] and decl["2026"].due_on == date(2026, 12, 31) and decl["2026"].certainty == "high"
    assert "1447-C-SD" in decl["2026"].title and "SIE" in decl["2026"].detail
    pay = items(view, "cfe_payment")
    assert "2026" not in pay and pay["2027"].due_on == date(2027, 12, 15)
    assert "5 000" in pay["2027"].detail
    ir = items(view, "income_tax")
    assert "2026" not in ir and ir["2027"].due_on == date(2027, 5, 19) and ir["2027"].certainty == "low"
    assert "impots.gouv" in ir["2027"].detail


def test_no_company_date_no_dated_obligation_and_missing() -> None:
    view = compute(TODAY, settings(), [])
    assert not {i.kind for i in view.items} & {"urssaf", "cfe_declaration", "cfe_payment", "income_tax", "domain_renewal"}
    assert view.missing == ["Date de création de la micro-entreprise", "Date d'échéance du domaine"]
    full = compute(TODAY, settings(date(2026, 3, 1), domain=date(2027, 1, 1)), [])
    assert full.missing == []


def test_domain_renewal_states() -> None:
    def state(due: date) -> str:
        return items(compute(TODAY, settings(domain=due), []), "domain_renewal")[str(due.year)].state

    assert state(TODAY + timedelta(days=30)) == "soon"
    assert state(TODAY + timedelta(days=31)) == "upcoming"
    assert state(TODAY + timedelta(days=7)) == "soon"
    assert state(TODAY) == "due_today"
    assert state(TODAY - timedelta(days=1)) == "overdue"


def test_pending_keys_and_legal_then_twelve_months() -> None:
    view = compute(TODAY, settings(), [])
    k = items(view, "key_rotation")["initial"]
    assert k.state == "pending" and k.due_on is None and k.days_left is None
    assert "VAPID" in k.detail and "SUPABASE_DB_URL" in k.detail
    assert items(view, "legal_review")["initial"].state == "pending"

    done = [ev("key_rotation", "initial", date(2028, 2, 29)), ev("legal_review", "initial", date(2026, 11, 30))]
    view = compute(date(2028, 3, 1), settings(), done)
    nxt = items(view, "key_rotation")
    assert nxt["initial"].state == "done" and nxt["2029"].due_on == date(2029, 2, 28)  # bissextile
    assert items(view, "legal_review")["2027"].due_on == date(2027, 11, 30)


def test_rules_check_each_january_first() -> None:
    got = items(compute(TODAY, settings(), []), "rules_check")
    assert got["2027"].due_on == date(2027, 1, 1) and "2026" not in got
    assert got["2027"].certainty == "high" and got["2027"].state == "upcoming"


def test_states_done_sorting_horizon() -> None:
    created = date(2025, 1, 15)
    events = [ev("urssaf", "2026-T3", date(2026, 10, 20), 100_000), ev("cfe_declaration", "2025", date(2025, 12, 1))]
    view = compute(TODAY, settings(created, domain=date(2026, 12, 1)), events)
    states = [i.state for i in view.items]
    assert states[0] == "overdue" and "pending" in states
    # tri : en retard < sans date < reste par échéance ; faits à la fin
    last_open = max(n for n, s in enumerate(states) if s != "done")
    assert all(s == "done" for s in states[last_open + 1 :])
    overdue_idx = [n for n, s in enumerate(states) if s == "overdue"]
    assert overdue_idx == list(range(len(overdue_idx)))
    upcoming = [i.due_on for i in view.items if i.state in ("due_today", "soon", "upcoming")]
    assert upcoming == sorted(upcoming)  # type: ignore[type-var]
    assert items(view, "urssaf")["2026-T3"].state == "done" and items(view, "urssaf")["2026-T3"].amount_cents == 100_000
    assert items(view, "domain_renewal")["2026"].state == "due_today"
    # horizon : rien au-delà de 400 jours
    limit = TODAY + timedelta(days=400)
    assert all(i.due_on is None or i.due_on <= limit for i in view.items)
    # un fait vieux de plus d'un an disparaît
    old = compute(TODAY, settings(created), [ev("urssaf", "2025-T2", date(2025, 6, 1), 5)])
    assert "2025-T2" not in items(old, "urssaf")


def test_unknown_kinds_ignored() -> None:
    view = compute(TODAY, settings(), [ev(DIGEST_KIND, "2026-12-01"), ev("mystere", "x")])
    assert all(i.kind not in (DIGEST_KIND, "mystere") for i in view.items)


@pytest.mark.parametrize(
    ("cents", "level"),
    [
        (0, "ok"), (2_999_999, "ok"), (3_000_000, "watch"), (3_749_999, "watch"),
        (3_750_001, "over_base"), (4_125_000, "over_base"), (4_125_001, "over_upper"),
    ],
)
def test_vat_levels(cents: int, level: str) -> None:
    view = compute(TODAY, settings(date(2025, 1, 5)), [ev("urssaf", "2026-T1", amount=cents)])
    assert view.vat.level == level and view.vat.revenue_cents == cents and view.vat.year == 2026
    assert view.vat.base_threshold_cents == 3_750_000 and view.vat.upper_threshold_cents == 4_125_000


def test_vat_only_current_year_and_monthly_periods() -> None:
    events = [
        ev("urssaf", "2025-T4", amount=9_000_000), ev("urssaf", "2026-03", amount=1_000_000),
        ev("urssaf", "2026-T2", amount=500_000), ev("cfe_payment", "2026"),
    ]
    vat = compute(TODAY, settings(date(2025, 1, 5)), events).vat
    assert vat.revenue_cents == 1_500_000 and "revérifier" in vat.note and "trimestre" in vat.note
    over = compute(TODAY, settings(), [ev("urssaf", "2026-T1", amount=4_200_000)]).vat
    assert "dès le jour du dépassement" in over.note
    base = compute(TODAY, settings(), [ev("urssaf", "2026-T1", amount=3_800_000)]).vat
    assert "1er janvier suivant" in base.note


def test_due_period_exists() -> None:
    s = settings(date(2025, 1, 15))
    assert due_period_exists(TODAY, s, [], "urssaf", "2026-T1")  # en retard
    assert due_period_exists(TODAY, s, [], "urssaf", "2027-T1")
    assert due_period_exists(TODAY, s, [ev("urssaf", "2026-T2", amount=1)], "urssaf", "2026-T2")  # déjà fait
    assert not due_period_exists(TODAY, s, [], "urssaf", "2030-T1")  # trop loin
    assert not due_period_exists(TODAY, s, [], "urssaf", "2024-T4")  # avant la création
    assert not due_period_exists(TODAY, settings(), [], "urssaf", "2026-T1")
    assert due_period_exists(TODAY, settings(), [], "key_rotation", "initial")
    assert not due_period_exists(TODAY, settings(), [], "bidon", "initial")


def test_digest_days_and_weekly_overdue() -> None:
    s = settings(domain=date(2026, 12, 8))
    assert digest(compute(TODAY, s, [])) is not None  # J-7
    for d in (date(2026, 12, 7), date(2026, 12, 8)):  # J-1 et J
        assert digest(compute(d, s, [])) is not None
    assert digest(compute(date(2026, 12, 4), s, [])) is None  # J-4 : rien
    assert digest(compute(date(2026, 12, 9), s, [])) is not None  # lendemain de l'échéance
    assert digest(compute(date(2026, 12, 14), s, [])) is not None  # lundi : rappel hebdomadaire groupé
    assert digest(compute(date(2026, 12, 15), s, [])) is None  # mardi suivant : rien
    assert digest(compute(date(2026, 12, 12), s, [])) is None  # samedi : rien
    p = digest(compute(date(2026, 12, 8), s, []))
    assert p is not None and p.title == "Obligations : 1 à traiter" and p.url == "/obligations"
    assert "domaine" in p.body
    # J-30 : domaine seulement
    assert digest(compute(date(2026, 11, 8), settings(domain=date(2026, 12, 8)), [])) is not None


def test_digest_nothing_and_vat_first_of_month_and_three_titles() -> None:
    assert digest(compute(TODAY, settings(), [])) is None  # clés en attente : jamais dans le résumé
    over = [ev("urssaf", "2026-T1", amount=3_800_000)]
    assert digest(compute(date(2026, 12, 2), settings(), over)) is None
    p = digest(compute(date(2026, 12, 1), settings(), over))
    assert p is not None and "TVA" in p.body
    s = settings(date(2025, 1, 5), domain=date(2027, 1, 1))
    many = compute(date(2027, 1, 1), s, [])  # domaine J0, rules_check J0, T4 J-?; plusieurs en même temps
    p = digest(many)
    assert p is not None and p.body.count(" ; ") <= 2


# --- Marqueur d'envoi et notifier -------------------------------------------------------------------


class FakeObligations:
    def __init__(self, s: ObligationSettings, events: list[ObligationEvent] | None = None) -> None:
        self.s, self.events = s, events or []
        self.marked: set[date] = set()
        self.fail = False

    async def get_settings(self) -> ObligationSettings:
        if self.fail:
            raise RuntimeError("base illisible")
        return self.s

    async def save_settings(self, settings: ObligationSettings) -> None:
        self.s = settings

    async def list_events(self) -> list[ObligationEvent]:
        return [e for e in self.events if e.kind != DIGEST_KIND]

    async def upsert_event(self, event: ObligationEvent) -> None:
        self.events = [e for e in self.events if (e.kind, e.period) != (event.kind, event.period)] + [event]

    async def delete_event(self, kind: str, period: str) -> None:
        self.events = [e for e in self.events if (e.kind, e.period) != (kind, period)]

    async def try_mark_digest(self, day: date) -> bool:
        if day in self.marked:
            return False
        self.marked.add(day)
        return True


def paris(h: int, day: int = 8) -> datetime:
    return datetime(2026, 12, day, h - 1, 0, tzinfo=UTC)  # décembre : Paris = UTC+1


def make(obl: FakeObligations, subs: bool = True) -> tuple[Notifier, list[PushPayload]]:
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    return Notifier(FakeDb(), FakeStore([stored()] if subs else []), sender, obl), sent


DUE_SOON = settings(domain=date(2026, 12, 8))  # J0 le 8 décembre


async def test_notifier_digest_before_9_nothing_after_once() -> None:
    obl = FakeObligations(DUE_SOON)
    n, sent = make(obl)
    assert await n.poll_once(paris(8)) == 0 and not sent and not obl.marked  # 8 h Paris : rien
    assert await n.poll_once(paris(9)) == 1 and sent[0].title.startswith("Obligations")
    assert await n.poll_once(paris(10)) == 0 and len(sent) == 1  # une fois par jour


async def test_notifier_digest_once_after_restart() -> None:
    obl = FakeObligations(DUE_SOON)
    n1, sent1 = make(obl)
    await n1.poll_once(paris(9))
    n2, sent2 = make(obl)  # nouveau processus : le marqueur en base empêche le doublon
    await n2.poll_once(paris(11))
    assert len(sent1) == 1 and not sent2


async def test_notifier_digest_none_does_not_mark_and_no_subscribers() -> None:
    obl = FakeObligations(settings())
    n, sent = make(obl)
    await n.poll_once(paris(9))
    assert not sent and not obl.marked  # rien à envoyer : jour non marqué
    obl2 = FakeObligations(DUE_SOON)
    n2, sent2 = make(obl2, subs=False)
    await n2.poll_once(paris(9))
    assert not sent2 and not obl2.marked


async def test_notifier_obligation_error_does_not_block_others() -> None:
    obl = FakeObligations(DUE_SOON)
    obl.fail = True
    db = FakeDb()
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    n = Notifier(db, FakeStore([stored()]), sender, obl)
    t = n.cursor + timedelta(seconds=30)
    db.visits.append({"business_id": "b1", "visits": 2, "last_at": t.isoformat(), "day": n._day.isoformat()})
    assert await n.poll_once(t + timedelta(seconds=1)) == 1
    assert sent[0].title == "Démo ouverte : Boulangerie Martin"


# --- Dépôt (faux client Supabase) -------------------------------------------------------------------


class _Res:
    def __init__(self, data: list[dict[str, Any]]) -> None:
        self.data = data


class _Q:
    def __init__(self, db: _Db) -> None:
        self.db, self.op, self.payload, self.filters, self.opts = db, "select", None, [], {}

    def select(self, *_: Any) -> _Q:
        return self

    def upsert(self, row: dict[str, Any], **opts: Any) -> _Q:
        self.op, self.payload, self.opts = "upsert", row, opts
        return self

    def delete(self) -> _Q:
        self.op = "delete"
        return self

    def eq(self, c: str, v: Any) -> _Q:
        self.filters.append(("eq", c, v))
        return self

    def lt(self, c: str, v: Any) -> _Q:
        self.filters.append(("lt", c, v))
        return self

    def order(self, *_: Any) -> _Q:
        return self

    def range(self, *_: Any) -> _Q:
        return self

    def limit(self, *_: Any) -> _Q:
        return self

    async def execute(self) -> _Res:
        rows = self.db.rows
        if self.op == "delete":
            def hit(r: dict[str, Any]) -> bool:
                return all((r[c] == v) if op == "eq" else (r[c] < v) for op, c, v in self.filters)

            self.db.rows = [r for r in rows if not hit(r)]
            return _Res([])
        if self.op == "upsert":
            assert self.payload is not None
            key = (self.payload["kind"], self.payload["period"])
            exists = any((r["kind"], r["period"]) == key for r in rows)
            if exists and self.opts.get("ignore_duplicates"):
                return _Res([])
            self.db.rows = [r for r in rows if (r["kind"], r["period"]) != key] + [self.payload]
            return _Res([self.payload])
        return _Res(list(rows))


class _Db:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def table(self, name: str) -> _Q:
        assert name == "obligation_events"
        return _Q(self)


async def test_try_mark_digest_once_and_cleanup() -> None:
    db = _Db()
    db.rows = [
        {"kind": DIGEST_KIND, "period": "2026-09-01", "done_on": "2026-09-01"},
        {"kind": "urssaf", "period": "2026-T1", "done_on": "2026-01-01", "amount_cents": 1},
    ]
    repo = SupabaseObligationsStore(db)
    assert await repo.try_mark_digest(date(2026, 12, 1)) is True
    assert await repo.try_mark_digest(date(2026, 12, 1)) is False
    periods = {(r["kind"], r["period"]) for r in db.rows}
    assert (DIGEST_KIND, "2026-09-01") not in periods and ("urssaf", "2026-T1") in periods  # > 60 j purgé


# --- Routes -----------------------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


async def _client(repo: FakeObligations) -> tuple[Any, httpx.AsyncClient]:
    app = create_app(store=InMemoryJobStore(), obligations_store=repo)
    return app, httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_routes_auth_and_validation() -> None:
    repo = FakeObligations(settings(date(2025, 1, 15)))
    app, c = await _client(repo)
    async with app.router.lifespan_context(app), c:
        for method, url in (("GET", "/obligations"), ("PUT", "/obligations/settings"),
                            ("POST", "/obligations/done"), ("DELETE", "/obligations/done?kind=urssaf&period=2026-T1")):
            assert (await c.request(method, url, json={})).status_code == 401
        post = lambda body: c.post("/obligations/done", json=body, headers=AUTH_HEADERS)  # noqa: E731
        base = {"kind": "urssaf", "period": "2026-T1", "doneOn": "2026-04-20", "amountCents": 10}
        assert (await post({**base, "kind": "inconnu"})).status_code == 422
        assert (await post({k: v for k, v in base.items() if k != "amountCents"})).status_code == 422
        assert (await post({"kind": "cfe_payment", "period": "2026", "doneOn": "2026-04-20", "amountCents": 1})).status_code == 422
        assert (await post({**base, "doneOn": "2999-01-01"})).status_code == 422
        assert (await post({**base, "period": "2031-T1"})).status_code == 422
        assert (await post({**base, "amountCents": -1})).status_code == 422
        assert (await post({**base, "extra": 1})).status_code == 422
        assert (await post({**base, "kind": "digest_sent"})).status_code == 422
        r = await c.delete("/obligations/done?kind=zzz&period=1", headers=AUTH_HEADERS)
        assert r.status_code == 422


async def test_routes_success_flow() -> None:
    repo = FakeObligations(settings())
    app, c = await _client(repo)
    h = {**AUTH_HEADERS, "X-Vitro-Admin": "fondateur@example.invalid"}
    async with app.router.lifespan_context(app), c:
        r = await c.get("/obligations", headers=AUTH_HEADERS)
        body = r.json()
        assert r.status_code == 200 and body["missing"] and set(body) == {"today", "settings", "items", "vat", "missing"}
        assert body["vat"]["baseThresholdCents"] == 3_750_000

        put = {"companyCreatedOn": "2025-01-15", "urssafPeriodicity": "QUARTERLY", "domainRenewalOn": None}
        r = await c.put("/obligations/settings", json=put, headers=h)
        assert r.status_code == 200 and r.json()["settings"]["companyCreatedOn"] == "2025-01-15"
        assert any(i["kind"] == "urssaf" for i in r.json()["items"])
        assert (await c.put("/obligations/settings", json={**put, "urssafPeriodicity": "X"}, headers=h)).status_code == 422
        assert (await c.put("/obligations/settings", json={**put, "companyCreatedOn": "15/01/2025"}, headers=h)).status_code == 422
        assert (await c.put("/obligations/settings", json={**put, "companyCreatedOn": "1999-01-01"}, headers=h)).status_code == 422

        done = {"kind": "urssaf", "period": "2025-T2", "doneOn": "2025-07-20", "amountCents": 120000}
        r = await c.post("/obligations/done", json=done, headers=h)
        assert r.status_code == 200 and len(repo.events) == 1
        r = await c.post("/obligations/done", json={**done, "amountCents": 130000}, headers=h)  # upsert
        assert len(repo.events) == 1 and repo.events[0].amount_cents == 130000
        r = await c.delete("/obligations/done?kind=urssaf&period=2025-T2", headers=h)
        assert r.status_code == 200 and repo.events == []


def test_vat_previous_year_over_base_keeps_alert_in_january() -> None:
    s = settings(date(2025, 1, 15))
    events = [ev("urssaf", "2026-T4", amount=3_800_000)]
    view = compute(date(2027, 1, 20), s, events)
    assert view.vat.year == 2027 and view.vat.revenue_cents == 0
    assert view.vat.level == "over_base" and "2026" in view.vat.note
    # Sous le seuil l'an passé : rien
    assert compute(date(2027, 1, 20), s, [ev("urssaf", "2026-T4", amount=3_000_000)]).vat.level == "ok"


def test_digest_groups_all_overdue_on_monday() -> None:
    s = settings(date(2027, 2, 15), domain=date(2027, 8, 1))
    monday = date(2028, 1, 31) + timedelta(days=(7 - date(2028, 1, 31).weekday()) % 7)
    p = digest(compute(monday, s, []))
    assert p is not None and p.title.startswith("Obligations : ") and int(p.title.split(": ")[1].split()[0]) >= 3


def test_vat_threshold_is_strictly_exceeded() -> None:
    s = settings(date(2025, 1, 15))
    at_base = [ev("urssaf", "2026-T2", amount=3_750_000)]
    assert compute(date(2026, 8, 10), s, at_base).vat.level == "watch"  # égal au seuil : franchise conservée
    assert compute(date(2026, 8, 10), s, [ev("urssaf", "2026-T2", amount=3_750_001)]).vat.level == "over_base"
    assert compute(date(2026, 8, 10), s, [ev("urssaf", "2026-T2", amount=4_125_000)]).vat.level == "over_base"
    assert compute(date(2026, 8, 10), s, [ev("urssaf", "2026-T2", amount=4_125_001)]).vat.level == "over_upper"


def test_vat_previous_year_wins_and_january_warning() -> None:
    s = settings(date(2025, 1, 15))
    both = [ev("urssaf", "2026-T4", amount=3_800_000), ev("urssaf", "2027-T1", amount=3_800_000)]
    v = compute(date(2027, 5, 10), s, both).vat
    assert v.level == "over_base" and "depuis le 1er janvier 2027" in v.note
    early = compute(date(2027, 1, 20), s, [ev("urssaf", "2026-T3", amount=100)]).vat
    assert early.note.startswith("Attention : chiffre d'affaires 2026 incomplet")
    assert not compute(date(2027, 1, 20), s, [ev("urssaf", "2026-T4", amount=100)]).vat.note.startswith("Attention")


def test_digest_mentions_remaining_count() -> None:
    s = settings(date(2025, 1, 15), domain=date(2026, 6, 1))
    monday = date(2027, 3, 1)  # lundi : tous les retards regroupés
    p = digest(compute(monday, s, []))
    assert p is not None and "autre" in p.body
