"""Autopilote : planification pure, rotation, plafond, orchestration, routes et boucle de fond."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest

from core.autopilot import (
    AutopilotSettings,
    AutopilotTarget,
    MemoryAutopilotStore,
    autopilot_loop,
    next_run_at,
    pick_target,
    plan_estimate,
    run_autopilot,
    should_run,
)
from core.config import get_settings
from core.costs import EST_COST_PER_MESSAGE, EST_COST_PER_PLACE, EST_COST_PER_SITE
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore, default_fake_hunt


@pytest.fixture(autouse=True)
def _secret(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def settings(**kw: Any) -> AutopilotSettings:
    base: dict[str, Any] = {"enabled": True, "run_hour": 7, "daily_cap_usd": Decimal("0.50"), "outreach_limit": 5,
                            "last_run_on": None}
    return AutopilotSettings(**{**base, **kw})


def paris(y: int, m: int, d: int, h: int, mi: int = 0) -> datetime:
    from core.autopilot import PARIS

    return datetime(y, m, d, h, mi, tzinfo=PARIS).astimezone(UTC)


def target(n: int, *, last: datetime | None = None, enabled: bool = True, places: int = 10,
           generate: bool = True) -> AutopilotTarget:
    return AutopilotTarget(id=f"00000000-0000-0000-0000-{n:012d}", niche=f"Niche{n}", city=f"Ville{n}",
                           max_places=places, generate=generate, enabled=enabled, last_run_at=last,
                           created_at=datetime(2026, 1, n, tzinfo=UTC))


# ------------------------------------------------------------------ should_run

MONDAY = (2026, 12, 7)


def test_should_run_weekday_after_hour() -> None:
    assert should_run(settings(), paris(*MONDAY, 7))
    assert should_run(settings(), paris(*MONDAY, 17, 59))


def test_should_run_before_hour_and_from_18h() -> None:
    assert not should_run(settings(), paris(*MONDAY, 6, 59))
    assert not should_run(settings(), paris(*MONDAY, 18))
    assert not should_run(settings(), paris(*MONDAY, 22))


def test_should_run_weekend_and_disabled() -> None:
    assert not should_run(settings(), paris(2026, 12, 5, 9))  # samedi
    assert not should_run(settings(), paris(2026, 12, 6, 9))  # dimanche
    assert not should_run(settings(enabled=False), paris(*MONDAY, 9))


def test_should_run_already_run_today_but_not_yesterday() -> None:
    assert not should_run(settings(last_run_on=date(2026, 12, 7)), paris(*MONDAY, 9))
    assert should_run(settings(last_run_on=date(2026, 12, 4)), paris(*MONDAY, 9))


def test_should_run_uses_paris_day_not_utc() -> None:
    # 00:30 Paris lundi = dimanche 23:30 UTC : lundi à Paris, mais avant l'heure
    assert not should_run(settings(run_hour=6), paris(*MONDAY, 0, 30))
    # 07:30 Paris (CET) = 06:30 UTC
    assert should_run(settings(), datetime(2026, 12, 7, 6, 30, tzinfo=UTC))


def test_should_run_dst_changes() -> None:
    # Passage à l'heure d'été : dimanche 29 mars 2026 ; lundi 30 mars 07:00 Paris = 05:00 UTC (CEST)
    assert should_run(settings(), datetime(2026, 3, 30, 5, 0, tzinfo=UTC))
    assert not should_run(settings(), datetime(2026, 3, 30, 4, 59, tzinfo=UTC))
    # Heure d'hiver : dimanche 25 octobre 2026 ; lundi 26 octobre 07:00 Paris = 06:00 UTC (CET)
    assert should_run(settings(), datetime(2026, 10, 26, 6, 0, tzinfo=UTC))
    assert not should_run(settings(), datetime(2026, 10, 26, 5, 59, tzinfo=UTC))
    # 18:00 Paris l'été = 16:00 UTC : fermé
    assert not should_run(settings(), datetime(2026, 3, 30, 16, 0, tzinfo=UTC))
    assert should_run(settings(), datetime(2026, 3, 30, 15, 59, tzinfo=UTC))


def test_next_run_at() -> None:
    assert next_run_at(settings(enabled=False), paris(*MONDAY, 9)) is None
    assert next_run_at(settings(), paris(*MONDAY, 5)) == paris(*MONDAY, 7)
    assert next_run_at(settings(last_run_on=date(2026, 12, 7)), paris(*MONDAY, 9)) == paris(2026, 12, 8, 7)
    assert next_run_at(settings(), paris(2026, 12, 11, 19)) == paris(2026, 12, 14, 7)  # vendredi soir -> lundi
    assert next_run_at(settings(), paris(2026, 12, 6, 9)) == paris(2026, 12, 7, 7)  # dimanche -> lundi


# ------------------------------------------------------------------ pick_target


def test_pick_target_rotation_null_first_and_inactive_ignored() -> None:
    old, recent = datetime(2026, 12, 1, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC)
    targets = [target(1, last=recent), target(2, last=old), target(3, last=None), target(4, last=None, enabled=False)]
    assert pick_target(targets) is not None and pick_target(targets).id.endswith("3")  # type: ignore[union-attr]
    targets[2] = target(3, last=recent)
    assert pick_target(targets).id.endswith("2")  # type: ignore[union-attr]


def test_pick_target_stable_tie_and_none() -> None:
    assert pick_target([target(2), target(1)]).id.endswith("1")  # type: ignore[union-attr]
    assert pick_target([target(1, enabled=False)]) is None
    assert pick_target([]) is None


# ------------------------------------------------------------------ plafond


def test_plan_fits_without_reduction() -> None:
    cap = 10 * (EST_COST_PER_PLACE + EST_COST_PER_SITE) + 5 * EST_COST_PER_MESSAGE  # tout tient, sans marge
    plan = plan_estimate(target(1, places=10), 5, cap)
    assert plan.hunt_places == 10 and plan.outreach_limit == 5
    assert plan.hunt_estimate_usd + plan.outreach_estimate_usd <= cap + 1e-9


def test_plan_reduces_places_to_cap() -> None:
    plan = plan_estimate(target(1, places=20), 5, 0.30)
    assert plan.hunt_places is not None and 1 <= plan.hunt_places < 20
    assert plan.hunt_estimate_usd + plan.outreach_estimate_usd <= 0.30 + 1e-9
    without_generation = plan_estimate(target(1, places=20, generate=False), 0, 0.10)
    assert without_generation.hunt_places == int(0.10 // EST_COST_PER_PLACE)  # 0,10 / estimation par lieu


def test_plan_no_hunt_when_one_place_does_not_fit() -> None:
    one = EST_COST_PER_PLACE + EST_COST_PER_SITE  # 1 lieu avec génération
    plan = plan_estimate(target(1, places=10), 0, one * 1.5)  # 1 lieu tient, pas 2
    assert plan.hunt_places == 1
    drafts = 20 * EST_COST_PER_MESSAGE
    plan = plan_estimate(target(1, places=10), 20, drafts + one / 2)  # après les brouillons : moins d'un lieu
    assert plan.hunt_places is None and plan.outreach_limit == 20
    assert plan_estimate(None, 5, 0.5).hunt_places is None


# ------------------------------------------------------------------ orchestration


class Calls:
    def __init__(self, refuse: set[str] | None = None) -> None:
        self.launched: list[tuple[str, dict[str, Any], float]] = []
        self.refuse = refuse or set()
        self.notes: list[tuple[str, str]] = []

    async def launcher(self, kind: str, params: dict[str, Any], estimate: float) -> object:
        if kind in self.refuse:
            raise RuntimeError("refus")
        self.launched.append((kind, params, estimate))
        return object()

    async def notify(self, title: str, body: str) -> None:
        self.notes.append((title, body))


async def go(store: Any, calls: Calls, now: datetime, **kw: Any) -> Any:
    return await run_autopilot(store=store, launcher=calls.launcher, notify=calls.notify, clock=lambda: now, **kw)


async def test_run_launches_hunt_then_outreach_and_notifies_numbers_only() -> None:
    store = MemoryAutopilotStore(settings(daily_cap_usd=Decimal("1.00")))  # la cible tient entière dans le plafond
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=8, generate=True)
    calls = Calls()
    now = paris(*MONDAY, 8)
    report = await go(store, calls, now)
    assert report.ran and report.hunt_launched and report.outreach_launched
    assert [c[0] for c in calls.launched] == ["HUNT", "OUTREACH"]
    assert calls.launched[0][1] == {"niche": "Boulangerie", "city": "Lyon", "max_places": 8, "generate": True}
    assert calls.launched[1][1] == {"limit": 5}
    assert store.settings.last_run_on == date(2026, 12, 7)
    assert store.targets[0].last_run_at == now
    assert calls.notes == [("Autopilote", "Autopilote : chasse lancée (Boulangerie, Lyon, 8 lieux), 5 brouillons demandés")]
    # un second passage le même jour ne relance rien
    again = await go(store, calls, now + timedelta(minutes=5))
    assert not again.ran and len(calls.launched) == 2


async def test_reservation_lost_launches_nothing() -> None:
    class Lost(MemoryAutopilotStore):
        async def reserve_day(self, today: date) -> bool:
            return False

    store = Lost(settings())
    await store.add_target(niche="Coiffeur", city="Nantes", max_places=5, generate=False)
    calls = Calls()
    report = await go(store, calls, paris(*MONDAY, 9))
    assert not report.ran and report.reason == "reservation_lost"
    assert calls.launched == [] and calls.notes == []


async def test_unreadable_settings_launch_nothing() -> None:
    class Broken(MemoryAutopilotStore):
        async def get_settings(self) -> AutopilotSettings:
            raise RuntimeError("base injoignable")

    calls = Calls()
    report = await go(Broken(), calls, paris(*MONDAY, 9))
    assert not report.ran and report.reason == "settings_unreadable"
    assert calls.launched == [] and calls.notes == []
    assert not (await go(Broken(), calls, paris(*MONDAY, 9), force=True)).ran


async def test_refused_hunt_does_not_block_outreach_and_vice_versa() -> None:
    store = MemoryAutopilotStore(settings())
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=True)
    calls = Calls(refuse={"HUNT"})
    report = await go(store, calls, paris(*MONDAY, 9))
    assert not report.hunt_launched and report.outreach_launched
    assert [c[0] for c in calls.launched] == ["OUTREACH"]
    assert store.targets[0].last_run_at is None  # pas de rotation si refus
    assert "chasse refusée" in calls.notes[0][1]

    store2 = MemoryAutopilotStore(settings())
    await store2.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=True)
    calls2 = Calls(refuse={"OUTREACH"})
    report2 = await go(store2, calls2, paris(*MONDAY, 9))
    assert report2.hunt_launched and not report2.outreach_launched
    assert "brouillons refusés" in calls2.notes[0][1]


async def test_everything_refused_still_consumes_the_day_without_retry() -> None:
    """Choix assumé : la journée réservée reste consommée même si tout est refusé (pas de relance à chaque tick) ;
    la notification le dit, et « Lancer maintenant » reste possible."""
    store = MemoryAutopilotStore(settings())
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=True)
    calls = Calls(refuse={"HUNT", "OUTREACH"})
    now = paris(*MONDAY, 9)
    report = await go(store, calls, now)
    assert report.ran and not report.hunt_launched and not report.outreach_launched
    assert store.settings.last_run_on == date(2026, 12, 7)
    assert calls.notes == [("Autopilote", "Autopilote : chasse refusée, brouillons refusés")]
    again = await go(store, Calls(), now + timedelta(minutes=5))
    assert not again.ran and again.reason == "not_due"


async def test_no_target_still_sends_drafts_and_zero_outreach_means_none() -> None:
    store = MemoryAutopilotStore(settings())
    calls = Calls()
    await go(store, calls, paris(*MONDAY, 9))
    assert [c[0] for c in calls.launched] == ["OUTREACH"]
    store0 = MemoryAutopilotStore(settings(outreach_limit=0))
    await store0.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=False)
    calls0 = Calls()
    await go(store0, calls0, paris(*MONDAY, 9))
    assert [c[0] for c in calls0.launched] == ["HUNT"]


async def test_force_ignores_time_but_not_switch_and_keeps_last_run_on() -> None:
    store = MemoryAutopilotStore(settings(last_run_on=date(2026, 12, 7)))
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=False)
    calls = Calls()
    saturday = paris(2026, 12, 5, 22)
    report = await go(store, calls, saturday, force=True)
    assert report.ran and len(calls.launched) == 2
    assert store.settings.last_run_on == date(2026, 12, 7)
    off = MemoryAutopilotStore(settings(enabled=False))
    assert not (await go(off, Calls(), saturday, force=True)).ran


async def test_notification_failure_is_ignored(caplog: pytest.LogCaptureFixture) -> None:
    store = MemoryAutopilotStore(settings())
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=False)
    calls = Calls()

    async def boom(title: str, body: str) -> None:
        raise RuntimeError("push KO")

    with caplog.at_level(logging.INFO, logger="vitro.autopilot"):
        report = await run_autopilot(store=store, launcher=calls.launcher, notify=boom,
                                     clock=lambda: paris(*MONDAY, 9))
    assert report.ran and len(calls.launched) == 2
    assert "Boulangerie" not in caplog.text and "Lyon" not in caplog.text  # logs sans donnée de cible


# ------------------------------------------------------------------ boucle


async def test_loop_survives_exceptions_and_stops_on_cancel() -> None:
    count = 0

    async def tick() -> None:
        nonlocal count
        count += 1
        if count == 1:
            raise RuntimeError("panne")

    task = asyncio.create_task(autopilot_loop(tick, 0.001))
    for _ in range(200):
        if count >= 3:
            break
        await asyncio.sleep(0.005)
    assert count >= 3 and not task.done()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert task.cancelled()


# ------------------------------------------------------------------ routes


@asynccontextmanager
async def client_with(
    ap: MemoryAutopilotStore | None = None, jobs: InMemoryJobStore | None = None
) -> AsyncIterator[tuple[httpx.AsyncClient, MemoryAutopilotStore, InMemoryJobStore]]:
    ap = ap or MemoryAutopilotStore()
    jobs = jobs or InMemoryJobStore()

    async def no_outreach(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        return {"drafts": 0}, 0.0

    app = create_app(store=jobs, autopilot_store=ap, hunt_runner=default_fake_hunt, outreach_runner=no_outreach,
                     autopilot_loop_enabled=False)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c, ap, jobs


async def test_routes_require_auth() -> None:
    async with client_with() as (c, _, _):
        assert (await c.get("/autopilot")).status_code == 401
        assert (await c.put("/autopilot/settings", json={})).status_code == 401
        assert (await c.post("/autopilot/run-now")).status_code == 401


async def test_get_and_put_settings_validation() -> None:
    async with client_with() as (c, ap, _):
        got = (await c.get("/autopilot", headers=AUTH_HEADERS)).json()
        assert got["settings"]["enabled"] is False and got["nextRunAt"] is None and got["runs"] == []
        ok = {"enabled": True, "runHour": 8, "dailyCapUsd": 0.75, "outreachLimit": 3}
        resp = await c.put("/autopilot/settings", headers=AUTH_HEADERS, json=ok)
        assert resp.status_code == 200 and resp.json()["runHour"] == 8
        assert ap.settings.enabled and ap.settings.daily_cap_usd == Decimal("0.75")
        assert (await c.get("/autopilot", headers=AUTH_HEADERS)).json()["nextRunAt"] is not None
        for bad in (
            {**ok, "runHour": 5}, {**ok, "runHour": 18}, {**ok, "dailyCapUsd": 0.01}, {**ok, "dailyCapUsd": 5.5},
            {**ok, "dailyCapUsd": 0.123}, {**ok, "outreachLimit": 21}, {**ok, "outreachLimit": -1},
            {**ok, "extra": 1}, {**ok, "enabled": "oui"},
        ):
            assert (await c.put("/autopilot/settings", headers=AUTH_HEADERS, json=bad)).status_code == 422


async def test_get_503_when_unreadable() -> None:
    class Broken(MemoryAutopilotStore):
        async def get_settings(self) -> AutopilotSettings:
            raise RuntimeError("KO")

    async with client_with(Broken()) as (c, _, _):
        assert (await c.get("/autopilot", headers=AUTH_HEADERS)).status_code == 503


async def test_targets_crud_limit_and_duplicate() -> None:
    async with client_with() as (c, _, _):
        body = {"niche": "Boulangerie", "city": "Lyon", "maxPlaces": 8, "generate": False}
        created = await c.post("/autopilot/targets", headers=AUTH_HEADERS, json=body)
        assert created.status_code == 201 and created.json()["maxPlaces"] == 8
        dup = await c.post("/autopilot/targets", headers=AUTH_HEADERS, json={**body, "niche": "boulangerie"})
        assert dup.status_code == 409
        for bad in ({**body, "maxPlaces": 21}, {**body, "maxPlaces": 0}, {**body, "niche": "x"},
                    {**body, "city": "Lyon; DROP"}, {**body, "extra": 1}):
            assert (await c.post("/autopilot/targets", headers=AUTH_HEADERS, json=bad)).status_code == 422
        tid = created.json()["id"]
        patched = await c.patch(f"/autopilot/targets/{tid}", headers=AUTH_HEADERS, json={"enabled": False, "maxPlaces": 4})
        assert patched.status_code == 200 and patched.json()["enabled"] is False and patched.json()["maxPlaces"] == 4
        assert (await c.patch(f"/autopilot/targets/{tid}", headers=AUTH_HEADERS, json={})).status_code == 422
        unknown = "11111111-1111-1111-1111-111111111111"
        assert (await c.patch(f"/autopilot/targets/{unknown}", headers=AUTH_HEADERS, json={"enabled": True})).status_code == 404
        assert (await c.delete(f"/autopilot/targets/{unknown}", headers=AUTH_HEADERS)).status_code == 404
        assert (await c.delete(f"/autopilot/targets/{tid}", headers=AUTH_HEADERS)).status_code == 204
        for i in range(10):
            r = await c.post("/autopilot/targets", headers=AUTH_HEADERS, json={"niche": f"Metier{i}", "city": "Paris"})
            assert r.status_code == 201
        eleventh = await c.post("/autopilot/targets", headers=AUTH_HEADERS, json={"niche": "Autre", "city": "Paris"})
        assert eleventh.status_code == 409


async def test_run_now_requires_switch_launches_and_is_rate_limited() -> None:
    async with client_with() as (c, ap, jobs):
        assert (await c.post("/autopilot/run-now", headers=AUTH_HEADERS)).status_code == 409  # désactivé
    ap2 = MemoryAutopilotStore(settings(last_run_on=date(2026, 12, 7)))
    async with client_with(ap2) as (c, ap, jobs):
        await ap.add_target(niche="Boulangerie", city="Lyon", max_places=3, generate=False)
        first = await c.post("/autopilot/run-now", headers=AUTH_HEADERS)
        assert first.status_code == 202
        assert first.json()["huntLaunched"] and first.json()["outreachLaunched"]
        assert {j.kind for j in jobs.jobs.values()} == {"HUNT", "OUTREACH"}
        assert {j.requested_by for j in jobs.jobs.values()} == {"autopilote"}
        assert ap.settings.last_run_on == date(2026, 12, 7)  # intact
        assert (await c.post("/autopilot/run-now", headers=AUTH_HEADERS)).status_code == 429


async def test_no_background_loop_in_tests() -> None:
    app = create_app(store=InMemoryJobStore(), autopilot_store=MemoryAutopilotStore())
    async with app.router.lifespan_context(app):
        names = {t.get_name() for t in asyncio.all_tasks()}
        assert "autopilot" not in names


# ------------------------------------------------------------------ plafond par jour de Paris


class SpendingStore(MemoryAutopilotStore):
    """Dépenses du jour = estimations déjà lancées (comme les agent_jobs réservés)."""

    def __init__(self, s: AutopilotSettings, calls: Calls, base: float = 0.0) -> None:
        super().__init__(s)
        self.calls, self.base = calls, base

    async def spent_today(self, since: datetime) -> float:
        return self.base + sum(c[2] for c in self.calls.launched)


async def test_two_passes_same_day_do_not_exceed_cap() -> None:
    calls = Calls()
    store = SpendingStore(settings(daily_cap_usd=Decimal("0.50")), calls)
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=20, generate=True)
    now = paris(*MONDAY, 9)
    first = await go(store, calls, now)
    assert first.ran
    second = await go(store, calls, now + timedelta(minutes=1), force=True)
    third = await go(store, calls, now + timedelta(minutes=2), force=True)
    assert sum(c[2] for c in calls.launched) <= 0.50 + 1e-9
    assert not third.ran or sum(c[2] for c in calls.launched) <= 0.50 + 1e-9
    assert second.reason in ("ok", "cap_reached") and third.reason in ("ok", "cap_reached")


async def test_partial_remainder_reduces_places_and_zero_means_cap_reached() -> None:
    calls = Calls()
    store = SpendingStore(settings(outreach_limit=0, daily_cap_usd=Decimal("0.50")), calls, base=0.40)
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=20, generate=False)
    report = await go(store, calls, paris(*MONDAY, 9))
    assert report.hunt_places == int(0.10 // EST_COST_PER_PLACE)  # 0,10 restant / estimation par lieu
    full = SpendingStore(settings(), Calls(), base=0.50)
    blocked = Calls()
    result = await go(full, blocked, paris(*MONDAY, 9), force=True)
    assert not result.ran and result.reason == "cap_reached" and blocked.launched == []
    assert full.settings.last_run_on is None


async def test_unreadable_spent_launches_nothing() -> None:
    class Broken(MemoryAutopilotStore):
        async def spent_today(self, since: datetime) -> float:
            raise RuntimeError("KO")

    store = Broken(settings())
    await store.add_target(niche="Boulangerie", city="Lyon", max_places=5, generate=False)
    calls = Calls()
    report = await go(store, calls, paris(*MONDAY, 9))
    assert not report.ran and report.reason == "spent_unreadable"
    assert calls.launched == [] and store.settings.last_run_on is None


async def test_run_now_409_when_cap_reached() -> None:
    class Full(MemoryAutopilotStore):
        async def spent_today(self, since: datetime) -> float:
            return 99.0

    async with client_with(Full(settings())) as (c, _, _):
        resp = await c.post("/autopilot/run-now", headers=AUTH_HEADERS)
        assert resp.status_code == 409 and "Plafond du jour" in resp.json()["detail"]
