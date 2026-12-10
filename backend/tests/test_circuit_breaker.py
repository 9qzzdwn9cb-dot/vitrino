"""Étape 26 : durée maximale des missions, coupe-circuit après 3 échecs, lancement refusé si agent en pause."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest

import main
from core.config import get_settings
from agents.copywriter import CopywriterInputError
from core.jobs import Job
from main import BREAKER_SUFFIX, SERVER_STOP_ERROR, create_app, job_time_limit
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore, wait_for_job

HUNT_BODY = {"niche": "boulangerie", "city": "Lyon"}


class BreakerStore(InMemoryJobStore):
    async def recent_finished(self, agent_name: str, limit: int) -> list[Job]:
        done = [j for j in self.jobs.values()
                if j.agent_name == agent_name and j.status in ("SUCCEEDED", "FAILED")]
        done.sort(key=lambda j: j.finished_at or j.created_at, reverse=True)
        return [j.model_copy() for j in done[:limit]]


class FakeGate:
    def __init__(self, enabled: bool = True, fail_pause: bool = False) -> None:
        self.enabled = enabled
        self.fail_pause = fail_pause
        self.paused: list[str] = []

    async def is_enabled(self, name: str) -> bool:
        return self.enabled

    async def pause(self, name: str) -> None:
        if self.fail_pause:
            raise RuntimeError("base injoignable")
        self.paused.append(name)
        self.enabled = False


async def ok_runner(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    return {}, 0.0


async def boom_runner(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    raise RuntimeError("boum")


@pytest.fixture(autouse=True)
def secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@asynccontextmanager
async def client_for(store: BreakerStore, gate: FakeGate, runner: Any) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(store=store, hunt_runner=runner, agent_gate=gate)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c


async def run_hunt(client: httpx.AsyncClient, store: BreakerStore) -> Job:
    resp = await client.post("/missions/hunt", json=HUNT_BODY, headers=AUTH_HEADERS)
    assert resp.status_code in (200, 201, 202), resp.text
    return await wait_for_job(store, resp.json()["job"]["id"])


def seed(store: BreakerStore, status: str, error: str | None, age: int) -> None:
    now = datetime.now(UTC) - timedelta(minutes=age)
    store.seed_job(Job(id=f"00000000-0000-0000-0000-{age:012d}", agent_name="HUNTER", kind="HUNT", params={},
                       status=status, error=error, created_at=now, finished_at=now))  # type: ignore[arg-type]


def test_job_time_limit() -> None:
    assert job_time_limit("HUNT", {"max_places": 50}) == 900  # délai du run Apify
    assert job_time_limit("GENERATE_SITE", {"generate": True, "max_places": 50}) == 300
    assert job_time_limit("OUTREACH", {}) == 300
    assert job_time_limit("HUNT", {"generate": True, "max_places": 5}) == 1200
    assert job_time_limit("HUNT", {"generate": True, "max_places": 10}) == 1500
    assert job_time_limit("HUNT", {"generate": True, "max_places": 50}) == 1800


async def test_timeout_marks_failed(monkeypatch: pytest.MonkeyPatch) -> None:
    async def slow(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        await asyncio.sleep(5)
        return {}, 0.0

    monkeypatch.setattr(main, "job_time_limit", lambda kind, params: 0.05)
    store = BreakerStore()
    async with client_for(store, FakeGate(), slow) as client:
        job = await run_hunt(client, store)
    assert job.status == "FAILED"
    assert job.error == "Mission arrêtée : durée maximale de 0 min dépassée."


async def test_three_failures_pause_agent() -> None:
    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, boom_runner) as client:
        seed(store, "FAILED", "x", 20)
        seed(store, "FAILED", "y", 10)
        job = await run_hunt(client, store)
    assert gate.paused == ["HUNTER"]
    assert job.error is not None and job.error.endswith(BREAKER_SUFFIX) and job.error.startswith("boum")
    assert len(job.error) <= 500


async def test_success_in_between_does_not_pause() -> None:
    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, boom_runner) as client:
        seed(store, "FAILED", "x", 30)
        seed(store, "FAILED", "y", 20)
        seed(store, "SUCCEEDED", None, 10)
        job = await run_hunt(client, store)
    assert gate.paused == []
    assert job.error == "boum"


async def test_server_interruption_not_counted() -> None:
    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, boom_runner) as client:
        seed(store, "FAILED", SERVER_STOP_ERROR, 20)
        seed(store, "FAILED", "y", 10)
        job = await run_hunt(client, store)
    assert gate.paused == []
    assert job.error == "boum"


async def test_server_stop_does_not_trigger_breaker() -> None:
    started = asyncio.Event()

    async def hang(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        started.set()
        await asyncio.sleep(60)
        return {}, 0.0

    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, hang) as client:
        seed(store, "FAILED", "x", 20)
        seed(store, "FAILED", "y", 10)
        resp = await client.post("/missions/hunt", json=HUNT_BODY, headers=AUTH_HEADERS)
        job_id = resp.json()["job"]["id"]
        await asyncio.wait_for(started.wait(), 2)
    job = await store.get(job_id)
    assert job is not None and job.status == "FAILED" and job.error == SERVER_STOP_ERROR
    assert gate.paused == []


async def test_pause_failure_still_records_failure() -> None:
    store, gate = BreakerStore(), FakeGate(fail_pause=True)
    async with client_for(store, gate, boom_runner) as client:
        seed(store, "FAILED", "x", 20)
        seed(store, "FAILED", "y", 10)
        job = await run_hunt(client, store)
    assert job.status == "FAILED" and job.error == "boum"


async def test_launch_refused_when_agent_paused() -> None:
    store, gate = BreakerStore(), FakeGate(enabled=False)
    async with client_for(store, gate, ok_runner) as client:
        resp = await client.post("/missions/hunt", json=HUNT_BODY, headers=AUTH_HEADERS)
    assert resp.status_code == 409
    assert "Agent en pause" in resp.text
    assert store.jobs == {}


async def test_interruption_between_failures_is_skipped() -> None:
    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, boom_runner) as client:
        seed(store, "FAILED", "x", 30)
        seed(store, "FAILED", SERVER_STOP_ERROR, 20)
        seed(store, "FAILED", "y", 10)
        await run_hunt(client, store)
    assert gate.paused == ["HUNTER"]


async def test_input_error_not_counted() -> None:
    async def missing(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        raise CopywriterInputError("Commerce « zz » introuvable.")

    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, missing) as client:
        seed(store, "FAILED", "x", 20)
        seed(store, "FAILED", "y", 10)
        job = await run_hunt(client, store)
    assert gate.paused == []
    assert job.error == "Commerce « zz » introuvable."


async def test_runner_timeout_keeps_its_message() -> None:
    async def net(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        raise TimeoutError("Délai dépassé : apify")

    store, gate = BreakerStore(), FakeGate()
    async with client_for(store, gate, net) as client:
        job = await run_hunt(client, store)
    assert job.status == "FAILED" and job.error == "Délai dépassé : apify"
