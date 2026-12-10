"""Budget mensuel des API : seuils, alertes uniques, blocage, pagination, notifier, routes."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest

from core.budget import BudgetSettings, alert_to_send, month_key, start_of_month_paris, threshold_reached
from core.budget_repo import MemoryBudgetStore, SupabaseBudgetStore
from core.config import get_settings
from core.jobs import Job, SupabaseJobStore
from core.notifier import Notifier
from integrations.webpush import PushPayload
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore
from tests.test_push import FakeDb, FakeStore, stored


@pytest.fixture(autouse=True)
def _secret(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def cfg(budget: str = "15", month: str | None = None, percent: int | None = None, block: bool = True) -> BudgetSettings:
    return BudgetSettings(
        monthly_budget_usd=Decimal(budget), block_at_limit=block, last_alert_month=month, last_alert_percent=percent
    )


NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)

# --- Calculs purs ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "spent,expected",
    [(0, None), (7.49, None), (7.5, 50), (11.99, 50), (12.0, 80), (14.99, 80), (15.0, 100), (40, 100)],
)
def test_threshold_reached(spent: float, expected: int | None) -> None:
    assert threshold_reached(spent, 15) == expected


def test_threshold_no_float_error() -> None:
    assert threshold_reached(0.1 + 0.2, Decimal("0.6")) == 50  # 0.30000000000000004 contre 0.3 exact
    assert threshold_reached(Decimal("0.29"), Decimal("0.6")) is None


def test_alert_once_per_threshold_and_month() -> None:
    assert alert_to_send(7.5, cfg(), NOW) == 50
    assert alert_to_send(7.5, cfg(month="2026-12", percent=50), NOW) is None
    assert alert_to_send(12, cfg(month="2026-12", percent=50), NOW) == 80
    assert alert_to_send(11, cfg(month="2026-12", percent=80), NOW) is None  # budget relevé : jamais de retour en arrière
    assert alert_to_send(20, cfg(month="2026-12", percent=100), NOW) is None
    assert alert_to_send(7.5, cfg(month="2026-11", percent=100), NOW) == 50  # autre mois : repart de zéro


def test_direct_jump_sends_only_100() -> None:
    assert alert_to_send(30, cfg(), NOW) == 100


def test_month_boundaries_paris_vs_utc() -> None:
    late_utc = datetime(2026, 11, 30, 23, 30, tzinfo=UTC)  # déjà le 1er décembre à Paris (UTC+1)
    assert month_key(late_utc) == "2026-12"
    assert start_of_month_paris(late_utc) == datetime(2026, 11, 30, 23, 0, tzinfo=UTC)
    before = datetime(2026, 11, 30, 22, 59, tzinfo=UTC)
    assert month_key(before) == "2026-11"
    assert start_of_month_paris(before) == datetime(2026, 10, 31, 23, 0, tzinfo=UTC)  # fin octobre : UTC+1 (heure d'hiver)
    summer = datetime(2026, 7, 15, tzinfo=UTC)
    assert start_of_month_paris(summer) == datetime(2026, 6, 30, 22, 0, tzinfo=UTC)  # UTC+2


async def test_month_change_resets_alerts_with_store() -> None:
    store = MemoryBudgetStore(cfg(month="2026-11", percent=100))
    assert await store.try_mark_alert("2026-12", 50) is True
    assert await store.try_mark_alert("2026-12", 50) is False
    assert await store.try_mark_alert("2026-12", 80) is True


# --- Pagination de spent_since -----------------------------------------------------------------------


class _Q:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows, self.start, self.end = rows, 0, None

    def select(self, *_: Any) -> _Q:
        return self

    def gte(self, *_: Any) -> _Q:
        return self

    def order(self, *_: Any) -> _Q:
        return self

    def range(self, a: int, b: int) -> _Q:
        self.start, self.end = a, b
        return self

    async def execute(self) -> Any:
        class R:
            data = self.rows[self.start : (self.end or len(self.rows)) + 1]

        return R()


class _Db:
    def __init__(self, jobs: int, chats: int) -> None:
        self.t = {
            "agent_jobs": [{"id": str(i), "cost_usd": 0.01} for i in range(jobs)],
            "agent_messages": [{"id": str(i), "cost_usd": None} for i in range(chats)] + [{"id": "z", "cost_usd": 1}],
        }

    def table(self, name: str) -> _Q:
        return _Q(self.t[name])


async def test_spent_since_paginates_over_1000_rows() -> None:
    total = await SupabaseJobStore(_Db(2500, 1200)).spent_since(NOW)  # type: ignore[arg-type]
    assert round(total, 2) == 26.0  # 2500 x 0.01 + 1 $, les coûts NULL comptent 0


# --- Dépôt Supabase ----------------------------------------------------------------------------------


class _RepoQ:
    def __init__(self, db: _RepoDb, op: str, payload: dict[str, Any] | None = None) -> None:
        self.db, self.op, self.payload, self.filters = db, op, payload, []

    def select(self, *_: Any) -> _RepoQ:
        return self

    def limit(self, *_: Any) -> _RepoQ:
        return self

    def update(self, payload: dict[str, Any]) -> _RepoQ:
        return _RepoQ(self.db, "update", payload)

    def eq(self, col: str, val: Any) -> _RepoQ:
        self.filters.append((col, val))
        return self

    def is_(self, col: str, val: str) -> _RepoQ:
        self.filters.append((col, None if val == "null" else val))
        return self

    async def execute(self) -> Any:
        row = self.db.row

        class R:
            data: list[dict[str, Any]] = []

        if self.op == "select":
            R.data = [dict(row)] if row is not None else []
        elif row is not None and all(row.get(c) == v for c, v in self.filters):
            assert self.payload is not None
            row.update(self.payload)
            R.data = [dict(row)]
        return R()


class _RepoDb:
    def __init__(self, row: dict[str, Any] | None) -> None:
        self.row = row

    def table(self, _: str) -> Any:
        db = self

        class T:
            def select(self, *a: Any) -> _RepoQ:
                return _RepoQ(db, "select")

            def update(self, p: dict[str, Any]) -> _RepoQ:
                return _RepoQ(db, "update", p)

            def upsert(self, p: dict[str, Any], **_: Any) -> Any:
                class U:
                    async def execute(_s: Any) -> Any:
                        db.row = {**(db.row or {}), **p}

                return U()

        return T()


def row(**kw: Any) -> dict[str, Any]:
    return {"monthly_budget_usd": "15.00", "block_at_limit": True, "last_alert_month": None, "last_alert_percent": None, **kw}


async def test_repo_missing_row_gives_defaults_and_cannot_mark() -> None:
    repo = SupabaseBudgetStore(_RepoDb(None))
    s = await repo.get_settings()
    assert s.monthly_budget_usd == Decimal("15") and s.block_at_limit is True
    assert await repo.try_mark_alert("2026-12", 50) is False


async def test_repo_mark_alert_atomic_semantics() -> None:
    db = _RepoDb(row())
    repo = SupabaseBudgetStore(db)
    assert await repo.try_mark_alert("2026-12", 50) is True
    assert await repo.try_mark_alert("2026-12", 50) is False
    assert await repo.try_mark_alert("2026-12", 80) is True
    assert await repo.try_mark_alert("2026-12", 50) is False
    assert await repo.try_mark_alert("2027-01", 50) is True
    assert db.row is not None and db.row["last_alert_month"] == "2027-01"


async def test_repo_save_settings() -> None:
    db = _RepoDb(row())
    await SupabaseBudgetStore(db).save_settings(Decimal("20.50"), False)
    assert db.row is not None and db.row["monthly_budget_usd"] == "20.50" and db.row["block_at_limit"] is False
    assert "updated_at" in db.row


# --- Notifier ----------------------------------------------------------------------------------------


class SpyBudget(MemoryBudgetStore):
    def __init__(self, settings: BudgetSettings | None = None) -> None:
        super().__init__(settings)
        self.reads = 0
        self.fail = False

    async def get_settings(self) -> BudgetSettings:
        self.reads += 1
        if self.fail:
            raise RuntimeError("base illisible")
        return await super().get_settings()


def make_notifier(budget: SpyBudget, spent: list[float], subs: bool = True) -> tuple[Notifier, list[PushPayload]]:
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    async def spent_since(_: datetime) -> float:
        return spent[0]

    return Notifier(FakeDb(), FakeStore([stored()] if subs else []), sender, budget=budget, spent_since=spent_since), sent


async def test_notifier_sends_each_threshold_once_and_only_100_on_jump() -> None:
    budget, spent = SpyBudget(), [8.0]
    n, sent = make_notifier(budget, spent)
    assert await n.poll_once(NOW) == 1
    assert sent[0].title == "Budget API : 50 % du mois" and sent[0].body == "8.00 $ sur 15.00 $" and sent[0].url == "/finances"
    assert await n.poll_once(NOW + timedelta(minutes=11)) == 0  # même seuil : rien
    spent[0] = 40.0
    assert await n.poll_once(NOW + timedelta(minutes=22)) == 1  # saut direct : 100 seulement
    assert sent[1].title == "Budget API : 100 % du mois" and sent[1].body.endswith("nouvelles missions bloquées")
    assert len(sent) == 2


async def test_notifier_100_without_block_has_no_blocked_mention() -> None:
    budget, spent = SpyBudget(cfg(block=False)), [20.0]
    n, sent = make_notifier(budget, spent)
    await n.poll_once(NOW)
    assert "bloquées" not in sent[0].body


async def test_notifier_new_month_restarts() -> None:
    budget, spent = SpyBudget(cfg(month="2026-11", percent=100)), [8.0]
    n, sent = make_notifier(budget, spent)
    assert await n.poll_once(NOW) == 1 and sent[0].title.startswith("Budget API : 50")


async def test_notifier_no_subscribers_no_read() -> None:
    budget = SpyBudget()
    n, sent = make_notifier(budget, [20.0], subs=False)
    assert await n.poll_once(NOW) == 0 and not sent and budget.reads == 0


async def test_notifier_reads_at_most_every_10_minutes() -> None:
    budget = SpyBudget()
    n, _ = make_notifier(budget, [1.0])
    await n.poll_once(NOW)
    await n.poll_once(NOW + timedelta(minutes=9))
    assert budget.reads == 1
    await n.poll_once(NOW + timedelta(minutes=10))
    assert budget.reads == 2


async def test_notifier_budget_error_is_not_blocking() -> None:
    budget = SpyBudget()
    budget.fail = True
    n, sent = make_notifier(budget, [20.0])
    assert await n.poll_once(NOW) == 0 and not sent


# --- Routes et blocage -------------------------------------------------------------------------------


def job(cost: float, created: datetime) -> Job:
    return Job(id=str(uuid.uuid4()), agent_name="HUNTER", kind="HUNT", params={}, status="SUCCEEDED",
               cost_usd=cost, created_at=created)


async def client_for(
    store: InMemoryJobStore, budget: Any = None
) -> tuple[Any, httpx.AsyncClient]:
    app = create_app(store=store, budget_store=budget if budget is not None else MemoryBudgetStore())
    return app, httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


HUNT = {"niche": "boulangerie", "city": "Paris"}


async def test_month_block_on_and_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "50")  # le plafond du jour ne doit pas masquer le test
    get_settings.cache_clear()
    store = InMemoryJobStore()
    store.seed_job(job(14.99, start_of_month_paris(datetime.now(UTC)) + timedelta(minutes=1)))
    budget = MemoryBudgetStore(cfg("15"))
    app, c = await client_for(store, budget)
    async with app.router.lifespan_context(app), c:
        r = await c.post("/missions/hunt", json=HUNT, headers=AUTH_HEADERS)
        assert r.status_code == 429 and r.json()["detail"].startswith("Budget du mois dépassé :")
        assert "Modifiable dans Finances." in r.json()["detail"]
        await budget.save_settings(Decimal("15"), False)
        r = await c.post("/missions/hunt", json=HUNT, headers=AUTH_HEADERS)
        assert r.status_code == 202


async def test_day_cap_has_priority_over_month(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.01")
    get_settings.cache_clear()
    app, c = await client_for(InMemoryJobStore(), MemoryBudgetStore(cfg("1000")))
    async with app.router.lifespan_context(app), c:
        r = await c.post("/missions/hunt", json=HUNT, headers=AUTH_HEADERS)
        assert r.status_code == 429 and r.json()["detail"].startswith("Budget du jour dépassé")


async def test_settings_read_failure_applies_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "50")
    get_settings.cache_clear()
    store = InMemoryJobStore()
    store.seed_job(job(15.0, start_of_month_paris(datetime.now(UTC)) + timedelta(minutes=1)))
    broken = SpyBudget()
    broken.fail = True
    app, c = await client_for(store, broken)
    async with app.router.lifespan_context(app), c:
        r = await c.post("/missions/hunt", json=HUNT, headers=AUTH_HEADERS)
        assert r.status_code == 429 and "15.00 $" in r.json()["detail"]
        g = await c.get("/budget/month", headers=AUTH_HEADERS)
        assert g.status_code == 200 and g.json()["monthly_budget_usd"] == 15.0


async def test_get_budget_month_has_day_and_month() -> None:
    store = InMemoryJobStore()
    store.seed_job(job(3.0, datetime.now(UTC)))
    app, c = await client_for(store, MemoryBudgetStore(cfg("10", block=False)))
    async with app.router.lifespan_context(app), c:
        body = (await c.get("/budget/month", headers=AUTH_HEADERS)).json()
    assert {"budget_usd", "spent_today_usd", "remaining_usd"} <= body.keys()
    assert body["monthly_budget_usd"] == 10.0 and body["spent_month_usd"] == 3.0
    assert body["month_percent"] == 30 and body["block_at_limit"] is False
    assert body["month"] == month_key(datetime.now(UTC))


async def test_put_budget_settings_auth_validation_success() -> None:
    budget = MemoryBudgetStore()
    app, c = await client_for(InMemoryJobStore(), budget)
    async with app.router.lifespan_context(app), c:
        assert (await c.put("/budget/settings", json={"monthlyBudgetUsd": 20, "blockAtLimit": True})).status_code == 401
        bad: list[Any] = [
            {"monthlyBudgetUsd": 0.49, "blockAtLimit": True},
            {"monthlyBudgetUsd": 1000.01, "blockAtLimit": True},
            {"monthlyBudgetUsd": 10.123, "blockAtLimit": True},
            {"monthlyBudgetUsd": "20", "blockAtLimit": True},
            {"monthlyBudgetUsd": 20, "blockAtLimit": "yes"},
            {"monthlyBudgetUsd": 20},
            {"monthlyBudgetUsd": 20, "blockAtLimit": True, "extra": 1},
        ]
        for payload in bad:
            r = await c.put("/budget/settings", json=payload, headers=AUTH_HEADERS)
            assert r.status_code == 422, payload
        assert budget.settings.monthly_budget_usd == Decimal("15")
        r = await c.put("/budget/settings", json={"monthlyBudgetUsd": 20.5, "blockAtLimit": False}, headers=AUTH_HEADERS)
        assert r.status_code == 200
        assert r.json()["monthly_budget_usd"] == 20.5 and r.json()["block_at_limit"] is False
        assert budget.settings.monthly_budget_usd == Decimal("20.5") and budget.settings.block_at_limit is False
        assert r.json() == (await c.get("/budget/month", headers=AUTH_HEADERS)).json()


async def test_changing_budget_resets_alert_thresholds() -> None:
    store = MemoryBudgetStore(cfg("15"))
    assert await store.try_mark_alert("2026-12", 100)
    await store.save_settings(Decimal("15"), False)  # même montant : marqueur conservé
    assert not await store.try_mark_alert("2026-12", 50)
    await store.save_settings(Decimal("100"), True)  # nouveau plafond : les seuils repartent de zéro
    assert await store.try_mark_alert("2026-12", 50)
