"""Étape 75 : bac à sable des consignes d'agent (core/sandbox.py + POST /agents/{name}/sandbox). Aucun réseau."""

from __future__ import annotations

import copy
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest

from core.agents import AgentProfile
from core.config import get_settings
from core.llm import LlmError, LlmResult, LlmUsage
from core.sandbox import SandboxService, SupabaseSandboxRepository
from main import create_app
from tests.test_api import AUTH_HEADERS, InMemoryJobStore
from tests.test_concierge import configure_secret, make_config, ops_reply  # noqa: F401
from tests.test_copywriter import make_draft, make_raw
from tests.test_outreach import GOOD_BODY

ADMIN = {"X-Vitro-Admin": "alex@vitro.test"}
CURRENT = "CONSIGNE-ACTUELLE-AAA"
TRIAL = "CONSIGNE-ESSAI-ZZZ"
REQUEST = "Changer le titre en Pain frais chaque jour"
USAGE = LlmUsage(model="fake", input_tokens=1000, output_tokens=200, thinking_tokens=0)
BIZ_ID = "11111111-1111-1111-1111-111111111111"


class ReadOnlyRepo:
    """Faux repo : lectures seules ; toute autre méthode (une écriture) fait échouer le test."""

    def __init__(self, *, enabled: bool = True) -> None:
        self.enabled = enabled
        self.businesses: dict[str, dict[str, Any]] = {
            "dupont": {
                "id": BIZ_ID, "slug": "dupont", "name": "Boulangerie Dupont", "niche": "boulangerie", "status": "TRIAL",
                "phone": "+33612345678", "siret": "90000001000018", "old_website_url": None, "audit_score": None,
                "raw_data": make_raw().model_dump(mode="json"), "site_config": make_config(),
            },
            "vide": {
                "id": "2", "slug": "vide", "name": "Vide", "niche": "boulangerie", "status": "DISCARDED",
                "phone": None, "siret": None, "old_website_url": None, "audit_score": None,
                "raw_data": None, "site_config": None,
            },
        }
        self.facts: list[dict[str, Any]] = [{"category": "INTERDIT", "fact": "Pas de photos de l'équipe"}]
        self.reads: list[str] = []

    def __getattr__(self, name: str) -> Any:
        raise AssertionError(f"Accès non prévu au repo du bac à sable : {name}")

    async def get_profile(self, agent: str) -> AgentProfile:
        self.reads.append(f"profile:{agent}")
        return AgentProfile(name=agent, display_name=agent.title(), instructions=CURRENT, enabled=self.enabled)

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        b = self.businesses.get(slug)
        return copy.deepcopy(b) if b else None

    async def get_client_facts(self, business_id: str) -> list[dict[str, Any]]:
        self.reads.append("facts")
        return list(self.facts)


class RoutedLlm:
    """Répond selon l'agent (schéma demandé). ``fail_on`` : marqueur dans le prompt système qui déclenche une panne."""

    def __init__(self, *, fail_on: tuple[str, ...] = ()) -> None:
        self.fail_on = fail_on
        self.calls: list[dict[str, Any]] = []

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        self.calls.append(kwargs)
        system: str = kwargs["system"]
        if any(marker in system for marker in self.fail_on):
            raise LlmError(f"Gemini 500 {system} {kwargs['prompt']}")
        schema = kwargs["json_schema"]
        if "body" in schema.get("required", []):
            text = json.dumps({"body": GOOD_BODY})
        elif "operations" in schema.get("properties", {}):
            text = ops_reply({"op": "SET_HEADLINE", "value": "Pain frais chaque jour"}, summary="Titre changé.")
        else:
            text = make_draft()
        return LlmResult(text=text, usage=USAGE)


@asynccontextmanager
async def api(
    *, llm: RoutedLlm | None = None, repo: ReadOnlyRepo | None = None, store: InMemoryJobStore | None = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, ReadOnlyRepo, InMemoryJobStore, RoutedLlm]]:
    repo = repo or ReadOnlyRepo()
    llm = llm or RoutedLlm()
    jobs = store or InMemoryJobStore()
    app = create_app(store=jobs, sandbox=SandboxService(repo, llm))  # type: ignore[arg-type]
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                     headers=AUTH_HEADERS) as client:
            yield client, repo, jobs, llm


async def post(client: httpx.AsyncClient, agent: str = "COPYWRITER", *, slug: str = "dupont",
               instructions: str = TRIAL, request: str | None = None, **extra: Any) -> httpx.Response:
    body: dict[str, Any] = {"slug": slug, "instructions": instructions, **extra}
    if request is not None:
        body["request"] = request
    return await client.post(f"/agents/{agent}/sandbox", json=body, headers=ADMIN)


def system_of(llm: RoutedLlm, marker: str) -> list[str]:
    return [c["system"] for c in llm.calls if marker in c["system"]]


# --- forme des sorties --------------------------------------------------------------------------


async def test_outreach_output_shape() -> None:
    async with api() as (client, _, jobs, llm):
        resp = await post(client, "OUTREACH")
        assert resp.status_code == 200
        data = resp.json()
        assert data["agent"] == "OUTREACH" and data["errors"] == {"current": None, "candidate": None}
        for column in (data["current"], data["candidate"]):
            assert set(column) == {"angle", "message", "body", "warnings", "length"}
            assert isinstance(column["angle"], str) and column["warnings"] == []
            assert "STOP" in column["message"] and column["message"].startswith(column["body"][:20])
            assert column["length"] > len(column["body"]) > 0
        assert data["current"]["angle"] == data["candidate"]["angle"]  # stable par commerce
        assert len(llm.calls) == 2
        assert data["cost_usd"] == pytest.approx(2 * USAGE.cost_usd, abs=1e-6)


async def test_copywriter_output_shape() -> None:
    async with api() as (client, *_):
        data = (await post(client, "COPYWRITER")).json()
        col = data["candidate"]
        assert set(col) == {"headline", "subheadline", "cta_text", "services", "faq", "cliches", "attempts"}
        assert col["headline"] == "Du bon pain, tous les matins à Bellecour" and col["attempts"] == 1
        assert (col["services"][0]["name"], col["services"][0]["price"]) == ("Baguette tradition", "1,25 €")
        assert set(col["services"][0]) == {"name", "price", "description"}
        assert col["cliches"] == [] and isinstance(col["faq"], list)


async def test_copywriter_flags_cliches() -> None:
    class Cliche(RoutedLlm):
        async def generate_json(self, **kwargs: Any) -> LlmResult:
            res = await super().generate_json(**kwargs)
            return LlmResult(make_draft(subheadline="Une expérience unique au cœur du quartier."), res.usage)

    async with api(llm=Cliche()) as (client, *_):
        col = (await post(client, "COPYWRITER")).json()["candidate"]
        assert "experience unique" in col["cliches"]


async def test_concierge_output_shape_and_facts_used() -> None:
    async with api() as (client, repo, _, llm):
        data = (await post(client, "CONCIERGE", request=REQUEST)).json()
        col = data["candidate"]
        assert set(col) == {"summary", "changes", "unsupported"}
        assert col["summary"] == "Titre changé." and col["unsupported"] == []
        assert col["changes"] == ["Titre : Du bon pain → Pain frais chaque jour"]
        assert "facts" in repo.reads
        assert "Pas de photos de l'équipe" in llm.calls[0]["prompt"]


# --- consigne d'essai ----------------------------------------------------------------------------


@pytest.mark.parametrize(("agent", "request_"), [("OUTREACH", None), ("COPYWRITER", None), ("CONCIERGE", REQUEST)])
async def test_trial_instructions_only_in_candidate(agent: str, request_: str | None) -> None:
    async with api() as (client, _, _, llm):
        assert (await post(client, agent, request=request_)).status_code == 200
        with_trial = system_of(llm, TRIAL)
        with_current = system_of(llm, CURRENT)
        assert len(with_trial) == 1 and len(with_current) == 1
        assert CURRENT not in with_trial[0] and TRIAL not in with_current[0]


async def test_empty_instructions_allowed_and_model_kept() -> None:
    async with api() as (client, *_):
        assert (await post(client, "OUTREACH", instructions="")).status_code == 200


async def test_disabled_agent_is_usable() -> None:
    async with api(repo=ReadOnlyRepo(enabled=False)) as (client, *_):
        assert (await post(client, "COPYWRITER")).status_code == 200


# --- aucune écriture ----------------------------------------------------------------------------


class WriteForbiddenDb:
    """Faux client Supabase : lectures chaînables, toute écriture ou accès Storage lève."""

    def __init__(self) -> None:
        self.tables: list[str] = []
        self.storage_used = False

    @property
    def storage(self) -> Any:
        self.storage_used = True
        raise AssertionError("Storage interdit")

    def table(self, name: str) -> Any:
        self.tables.append(name)
        outer = self

        class Query:
            def select(self, *_: Any) -> Any:
                return self

            def eq(self, *_: Any) -> Any:
                return self

            def order(self, *_: Any, **__: Any) -> Any:
                return self

            def limit(self, *_: Any) -> Any:
                return self

            def __getattr__(self, verb: str) -> Any:
                raise AssertionError(f"Écriture interdite : {verb} sur {name}")

            async def execute(self) -> Any:
                class Res:
                    data = [{"name": "COPYWRITER", "display_name": "C", "instructions": "x", "enabled": False,
                             "category": "INFO", "fact": "f", **{"id": "1"}}]

                return Res()

        return Query()


async def test_supabase_repo_reads_only_and_disabled_profile_ok() -> None:
    db = WriteForbiddenDb()
    repo = SupabaseSandboxRepository(db)  # type: ignore[arg-type]
    profile = await repo.get_profile("COPYWRITER")
    assert profile.enabled is False
    await repo.get_business("dupont")
    await repo.get_client_facts("1")
    assert set(db.tables) == {"agents", "businesses", "client_facts"} and not db.storage_used


@pytest.mark.parametrize(("agent", "request_"), [("OUTREACH", None), ("COPYWRITER", None), ("CONCIERGE", REQUEST)])
async def test_no_write_outside_agent_jobs(agent: str, request_: str | None) -> None:
    async with api() as (client, repo, jobs, _):
        assert (await post(client, agent, request=request_)).status_code == 200
        assert not [r for r in repo.reads if not r.startswith(("profile:", "facts"))]
        assert len(jobs.jobs) == 1
        job = next(iter(jobs.jobs.values()))
        assert job.kind == "SANDBOX" and job.agent_name == agent and job.status == "SUCCEEDED"
        assert repo.businesses["dupont"]["site_config"] == make_config()  # intact


# --- entrées ------------------------------------------------------------------------------------


@pytest.mark.parametrize("agent", ["HUNTER", "AUTRE"])
async def test_other_agents_refused(agent: str) -> None:
    async with api() as (client, _, jobs, llm):
        resp = await post(client, agent)
        assert resp.status_code == 422 and not jobs.jobs and not llm.calls


async def test_concierge_request_required() -> None:
    async with api() as (client, _, jobs, _):
        assert (await post(client, "CONCIERGE")).status_code == 422
        assert (await post(client, "CONCIERGE", request="ab")).status_code == 422
        assert (await post(client, "CONCIERGE", request="a" * 2001)).status_code == 422
        assert not jobs.jobs


async def test_request_forbidden_for_other_agents() -> None:
    async with api() as (client, *_):
        assert (await post(client, "OUTREACH", request=REQUEST)).status_code == 422
        assert (await post(client, "COPYWRITER", request=REQUEST)).status_code == 422


async def test_request_boundaries_accepted() -> None:
    async with api() as (client, *_):
        assert (await post(client, "CONCIERGE", request="abc")).status_code == 200
    async with api() as (client, *_):
        assert (await post(client, "CONCIERGE", request="a" * 2000)).status_code == 200


async def test_instructions_limit_and_payload_cap() -> None:
    async with api() as (client, *_):
        assert (await post(client, instructions="a" * 4001)).status_code == 422
        big = await client.post("/agents/COPYWRITER/sandbox", content=b"x" * 70_000, headers=ADMIN)
        assert big.status_code == 413


async def test_invalid_body_422_without_echo() -> None:
    async with api() as (client, *_):
        resp = await client.post("/agents/COPYWRITER/sandbox", json={"slug": "dupont", "instructions": 12, "x": TRIAL},
                                 headers=ADMIN)
        assert resp.status_code == 422 and TRIAL not in resp.text
        resp = await post(client, slug="Pas Un Slug", instructions=TRIAL)
        assert resp.status_code == 422 and TRIAL not in resp.text and "Pas Un Slug" not in resp.text


async def test_unknown_business_404_and_missing_data_409() -> None:
    async with api() as (client, _, jobs, _):
        assert (await post(client, slug="inconnu")).status_code == 404
        for agent, request_ in (("OUTREACH", None), ("COPYWRITER", None), ("CONCIERGE", REQUEST)):
            resp = await post(client, agent, slug="vide", request=request_)
            assert resp.status_code == 409, agent
        assert not jobs.jobs


async def test_copywriter_without_contact_409() -> None:
    repo = ReadOnlyRepo()
    raw = make_raw().model_dump(mode="json")
    raw["phone"] = None
    raw["email"] = None
    repo.businesses["dupont"]["raw_data"] = raw
    async with api(repo=repo) as (client, _, jobs, llm):
        assert (await post(client, "COPYWRITER")).status_code == 409
        assert not llm.calls and not jobs.jobs


async def test_discarded_business_is_accepted_when_data_exists() -> None:
    repo = ReadOnlyRepo()
    repo.businesses["dupont"]["status"] = "DISCARDED"
    async with api(repo=repo) as (client, *_):
        assert (await post(client, "COPYWRITER")).status_code == 200


# --- protection --------------------------------------------------------------------------------


async def test_requires_bearer() -> None:
    async with api() as (client, _, jobs, llm):
        resp = await client.post("/agents/COPYWRITER/sandbox", json={"slug": "dupont", "instructions": ""},
                                 headers={"Authorization": ""})
        assert resp.status_code == 401
        resp = await client.post("/agents/COPYWRITER/sandbox", json={"slug": "dupont", "instructions": ""},
                                 headers={"Authorization": "Bearer faux"})
        assert resp.status_code == 401 and not jobs.jobs and not llm.calls


# --- limite, budget, mission ----------------------------------------------------------------------


async def test_cooldown_per_agent() -> None:
    async with api() as (client, _, jobs, llm):
        assert (await post(client, "OUTREACH")).status_code == 200
        resp = await post(client, "OUTREACH")
        assert resp.status_code == 429 and "Patientez" in resp.json()["detail"]
        assert len(jobs.jobs) == 1 and len(llm.calls) == 2
        assert (await post(client, "COPYWRITER")).status_code == 200  # un autre agent n'est pas bloqué


async def test_budget_exceeded_429(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.005")
    get_settings.cache_clear()
    async with api() as (client, _, jobs, llm):
        resp = await post(client, "COPYWRITER")
        assert resp.status_code == 429 and "Budget du jour dépassé" in resp.json()["detail"]
        assert not jobs.jobs and not llm.calls
        # le créneau est libéré : même agent possible dès que le budget le permet
        monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "50")
        get_settings.cache_clear()
        assert (await post(client, "COPYWRITER")).status_code == 200


async def test_job_params_never_contain_instructions_or_request() -> None:
    async with api() as (client, _, jobs, _):
        assert (await post(client, "CONCIERGE", request=REQUEST)).status_code == 200
        job = next(iter(jobs.jobs.values()))
        assert job.params == {"agent": "CONCIERGE", "slug": "dupont"}
        dumped = job.model_dump_json()
        assert TRIAL not in dumped and REQUEST not in dumped


# --- échecs ------------------------------------------------------------------------------------


async def test_one_column_failing_returns_the_other() -> None:
    async with api(llm=RoutedLlm(fail_on=(TRIAL,))) as (client, _, jobs, _):
        resp = await post(client, "COPYWRITER")
        assert resp.status_code == 200
        data = resp.json()
        assert data["current"] is not None and data["candidate"] is None
        assert data["errors"]["current"] is None and data["errors"]["candidate"]
        assert TRIAL not in resp.text
        job = next(iter(jobs.jobs.values()))
        assert job.status == "SUCCEEDED" and job.cost_usd == pytest.approx(USAGE.cost_usd, abs=1e-6)


async def test_both_failing_is_502_and_job_failed_without_input_in_error() -> None:
    llm = RoutedLlm(fail_on=(CURRENT, TRIAL))
    async with api(llm=llm) as (client, _, jobs, _):
        resp = await post(client, "CONCIERGE", request=REQUEST)
        assert resp.status_code == 502
        assert TRIAL not in resp.text and REQUEST not in resp.text
        job = next(iter(jobs.jobs.values()))
        assert job.status == "FAILED" and TRIAL not in (job.error or "") and REQUEST not in (job.error or "")
        # un échec de bac à sable ne met jamais l'agent en pause (aucun gate déclenché)


async def test_invalid_llm_output_gives_generic_error() -> None:
    class Bad(RoutedLlm):
        async def generate_json(self, **kwargs: Any) -> LlmResult:
            return LlmResult("pas du json", USAGE)

    async with api(llm=Bad()) as (client, *_):
        resp = await post(client, "COPYWRITER")
        assert resp.status_code == 502 and "pas du json" not in resp.text


async def _outreach_breaker(seeded: list[tuple[str, str, int]]) -> list[str]:
    """3e mission OUTREACH réelle en échec ; ``seeded`` = (kind, statut, ancienneté en minutes) déjà terminées."""
    from datetime import UTC, datetime, timedelta

    from core.jobs import Job
    from tests.test_circuit_breaker import BreakerStore, FakeGate, boom_runner, client_for

    store, gate = BreakerStore(), FakeGate()
    for n, (kind, state, age) in enumerate(seeded):
        when = datetime.now(UTC) - timedelta(minutes=age)
        store.seed_job(Job(id=f"00000000-0000-0000-0000-{n:012d}", agent_name="OUTREACH", kind=kind, params={},  # type: ignore[arg-type]
                           status=state, error="x", created_at=when, finished_at=when))  # type: ignore[arg-type]
    app = create_app(store=store, outreach_runner=boom_runner, agent_gate=gate)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                     headers=AUTH_HEADERS) as client:
            resp = await client.post("/missions/outreach", json={"limit": 1}, headers=ADMIN)
            assert resp.status_code == 202, resp.text
            from tests.test_api import wait_for_job

            await wait_for_job(store, resp.json()["job"]["id"])
    return gate.paused


async def test_sandbox_failures_never_trip_breaker() -> None:
    # 2 essais en échec + 1 vraie mission en échec : pas de pause
    assert await _outreach_breaker([("SANDBOX", "FAILED", 20), ("SANDBOX", "FAILED", 10)]) == []


async def test_sandbox_success_does_not_mask_real_failures() -> None:
    # 2 vraies échecs, un essai réussi entre les deux, puis un 3e échec réel : l'agent est mis en pause
    paused = await _outreach_breaker([("OUTREACH", "FAILED", 30), ("SANDBOX", "SUCCEEDED", 20),
                                      ("OUTREACH", "FAILED", 10)])
    assert paused == ["OUTREACH"]


async def test_service_unavailable_without_sandbox() -> None:
    app = create_app(store=InMemoryJobStore(), chat=object(), concierge=object())  # type: ignore[arg-type]
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                     headers=AUTH_HEADERS) as client:
            assert (await post(client)).status_code == 503
