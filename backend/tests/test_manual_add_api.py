"""Routes POST /places/search et POST /businesses/manual (contrat du QG)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from postgrest.exceptions import APIError

import main
from core.config import get_settings
from core.costs import EST_COST_PER_PLACE, EST_COST_PLACE_SEARCH
from core.database import MIGRATION_034_JOBS_HINT
from main import PlaceCandidateOut, create_app
from tests.test_api import AUTH_HEADERS, InMemoryJobStore, configure_test_secret, wait_for_job  # noqa: F401 — fixture autouse

PLACE_ID = "ChIJabcdefghij123456"
GOOD = {"placeId": PLACE_ID, "niche": "boulangerie", "source": "MANUAL", "contactRequestId": None}


class Gate:
    def __init__(self, enabled: bool = True) -> None:
        self.enabled = enabled

    async def is_enabled(self, name: str) -> bool: return self.enabled
    async def pause(self, name: str) -> None: self.enabled = False


@asynccontextmanager
async def client_for(store: InMemoryJobStore | None = None, **kwargs: Any) -> AsyncIterator[
        tuple[httpx.AsyncClient, InMemoryJobStore]]:
    st = store or InMemoryJobStore()

    async def no_score(slug: str) -> int | None:
        return None

    app = create_app(store=st, score_lookup=no_score, **kwargs)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            yield client, st


def candidates(n: int) -> list[PlaceCandidateOut]:
    return [PlaceCandidateOut(place_id=f"ChIJ{i:016d}", title=f"Boulangerie {i}", address="1 rue X, Lyon",
                              category="Boulangerie", website="https://x.fr" if i == 0 else None) for i in range(n)]


# --- /businesses/manual ----------------------------------------------------------------------------------------


async def test_manual_add_launches_add_business_job() -> None:
    seen: list[dict[str, Any]] = []

    async def runner(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        seen.append(params)
        return {"created": True, "slug": "boulangerie-x"}, 0.03

    async with client_for(add_business_runner=runner) as (client, store):
        resp = await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)
        assert resp.status_code == 202
        job = resp.json()["job"]
        assert job["kind"] == "ADD_BUSINESS" and job["agent_name"] == "HUNTER"
        assert store.jobs[job["id"]].cost_usd == EST_COST_PER_PLACE
        done = await wait_for_job(store, job["id"])
        assert done.status == "SUCCEEDED" and done.result == {"created": True, "slug": "boulangerie-x"}
    assert seen == [{"place_id": PLACE_ID, "niche": "boulangerie", "source": "MANUAL", "contact_request_id": None}]


async def test_inbound_accepts_contact_request_id() -> None:
    async def runner(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        return {"created": False, "reason": "déjà en base"}, 0.0

    body = {**GOOD, "source": "INBOUND", "contactRequestId": "11111111-2222-3333-4444-555555555555"}
    async with client_for(add_business_runner=runner) as (client, _):
        assert (await client.post("/businesses/manual", json=body, headers=AUTH_HEADERS)).status_code == 202


@pytest.mark.parametrize("patch", [
    {"placeId": "https://www.google.com/maps/place/Boulangerie"},  # jamais de lien brut
    {"placeId": "https://maps.app.goo.gl/abc123"},
    {"placeId": "ChIJshort"},
    {"placeId": "chij" + "a" * 20},
    {"niche": "x"},
    {"niche": "boulangerie; drop"},
    {"source": "HUNTER"},
    {"source": "MANUAL", "contactRequestId": "11111111-2222-3333-4444-555555555555"},
    {"source": "INBOUND", "contactRequestId": "pas-un-uuid"},
    {"source": "INBOUND"},  # pas de message reçu : la mention « suite à votre message » serait fausse
    {"extra": 1},
])
async def test_manual_add_validation(patch: dict[str, Any]) -> None:
    async with client_for() as (client, store):
        resp = await client.post("/businesses/manual", json={**GOOD, **patch}, headers=AUTH_HEADERS)
        assert resp.status_code == 422 and not store.jobs


async def test_manual_add_requires_auth() -> None:
    async with client_for() as (client, _):
        assert (await client.post("/businesses/manual", json=GOOD)).status_code == 401
        assert (await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"})).status_code == 401


async def test_manual_add_refused_when_hunter_is_paused() -> None:
    async with client_for(agent_gate=Gate(False)) as (client, store):
        resp = await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)
        assert resp.status_code == 409 and not store.jobs


async def test_manual_add_one_at_a_time_and_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    gate = asyncio.Event()

    async def slow(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        await gate.wait()
        return {}, 0.0

    async with client_for(add_business_runner=slow) as (client, _):
        assert (await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)).status_code == 202
        assert (await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)).status_code == 409
        gate.set()

    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.01")
    get_settings.cache_clear()
    async with client_for() as (client, store):
        assert (await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)).status_code == 429
        assert not store.jobs


class KindRejectingStore(InMemoryJobStore):
    """Base dont agent_jobs_kind_check n'a pas encore les nouveaux types."""

    async def create(self, **kwargs: Any) -> Any:
        raise APIError({"code": "23514", "message": "violates check constraint agent_jobs_kind_check"})


async def test_unapplied_kind_constraint_gives_clear_503() -> None:
    async with client_for(KindRejectingStore()) as (client, _):
        resp = await client.post("/businesses/manual", json=GOOD, headers=AUTH_HEADERS)
        assert resp.status_code == 503 and resp.json()["detail"] == MIGRATION_034_JOBS_HINT
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 503 and resp.json()["detail"] == MIGRATION_034_JOBS_HINT


# --- /places/search --------------------------------------------------------------------------------------------


async def test_search_returns_camel_case_candidates_and_counts_cost() -> None:
    calls: list[tuple[str, str]] = []

    async def searcher(name: str, city: str) -> tuple[list[PlaceCandidateOut], float]:
        calls.append((name, city))
        return candidates(7), 0.0251  # le contrat plafonne à 5

    async with client_for(place_searcher=searcher) as (client, store):
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 200
        data = resp.json()["candidates"]
        assert len(data) == 5 and calls == [("Chez Paul", "Lyon")]
        assert set(data[0]) == {"placeId", "title", "address", "category", "website"}
        assert data[0]["website"] == "https://x.fr" and data[1]["website"] is None
        (job,) = store.jobs.values()
        assert job.kind == "PLACE_SEARCH" and job.status == "SUCCEEDED" and job.cost_usd == 0.0251
        assert await store.spent_since(job.created_at) == 0.0251  # compté sur le budget du jour


@pytest.mark.parametrize("body", [
    {"name": "x", "city": "Lyon"}, {"name": "Chez Paul", "city": "L"}, {"name": "a" * 81, "city": "Lyon"},
    {"name": "Chez Paul; --", "city": "Lyon"}, {"name": "Chez Paul", "city": "Lyon", "extra": 1}, {"name": "Chez Paul"},
])
async def test_search_validation(body: dict[str, Any]) -> None:
    async with client_for() as (client, store):
        resp = await client.post("/places/search", json=body, headers=AUTH_HEADERS)
        assert resp.status_code == 422 and not store.jobs


async def test_search_budget_and_paused_agent(monkeypatch: pytest.MonkeyPatch) -> None:
    async def searcher(name: str, city: str) -> tuple[list[PlaceCandidateOut], float]:
        raise AssertionError("aucun appel payant attendu")

    async with client_for(place_searcher=searcher, agent_gate=Gate(False)) as (client, _):
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 409
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.01")
    get_settings.cache_clear()
    async with client_for(place_searcher=searcher) as (client, store):
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 429 and not store.jobs and EST_COST_PLACE_SEARCH > 0.01


async def test_search_failure_is_502_and_keeps_reserved_cost() -> None:
    async def broken(name: str, city: str) -> tuple[list[PlaceCandidateOut], float]:
        raise RuntimeError("Recherche Apify en échec : FAILED")

    async with client_for(place_searcher=broken) as (client, store):
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 502
        (job,) = store.jobs.values()
        assert job.status == "FAILED" and job.cost_usd == EST_COST_PLACE_SEARCH
        assert "Apify" not in resp.text  # aucun détail interne renvoyé


async def test_search_timeout_is_504(monkeypatch: pytest.MonkeyPatch) -> None:
    async def hang(name: str, city: str) -> tuple[list[PlaceCandidateOut], float]:
        await asyncio.sleep(5)
        return [], 0.0

    monkeypatch.setattr(main, "PLACE_SEARCH_TIMEOUT_S", 0.05)
    async with client_for(place_searcher=hang) as (client, store):
        resp = await client.post("/places/search", json={"name": "Chez Paul", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 504
        (job,) = store.jobs.values()
        assert job.status == "FAILED" and job.cost_usd == EST_COST_PLACE_SEARCH


async def test_search_candidates_use_free_apify_options(monkeypatch: pytest.MonkeyPatch) -> None:
    """La recherche demande 5 lieux, sans avis ni photos (coût minimal)."""
    from types import SimpleNamespace

    import agents.hunter as hunter
    from tests.test_hunter import make_place

    seen: dict[str, Any] = {}

    async def fake_search(**kwargs: Any) -> Any:
        seen.update(kwargs)
        return SimpleNamespace(places=[make_place(placeId=f"ChIJ{i:016d}") for i in range(8)], cost_usd=0.02)

    monkeypatch.setattr(hunter, "search_places", fake_search)
    monkeypatch.setattr(hunter, "get_settings", lambda: SimpleNamespace(
        apify_api_token=SimpleNamespace(get_secret_value=lambda: "t"), apify_gmaps_actor_id="a",
        hunter_max_charge_usd=0.5))
    places, cost = await hunter.search_place_candidates("Chez Paul", "Lyon")
    assert len(places) == 5 and cost == 0.02
    assert (seen["max_places"], seen["max_reviews"], seen["max_images"]) == (5, 0, 0)
    assert seen["query"] == "Chez Paul" and seen["location"] == "Lyon, France"
