"""Tests de l'API FastAPI (backend/main.py).

Couvre l'authentification, les garde-fous de concurrence et budget, la validation
des schémas, l'exécution asynchrone des runners et le cycle de vie (lifespan).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
import uuid

import httpx
import pytest

from core.config import get_settings
from core.costs import EST_COST_PER_PLACE
from core.jobs import Job, JobKind, JobStatus
from main import Runner, create_app

# -----------------------------------------------------------------------------
# InMemoryJobStore : stockage en mémoire pour les tests
# -----------------------------------------------------------------------------


class InMemoryJobStore:
    """Implémentation en mémoire du protocole JobStore (core/jobs.py)."""

    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}
        self.fail_unfinished_count: int = 0

    async def create(
        self,
        *,
        agent_name: str,
        kind: JobKind,
        params: dict[str, Any],
        requested_by: str | None,
        reserved_cost_usd: float = 0.0,
        job_id: str | None = None,
    ) -> Job:
        jid = job_id or str(uuid.uuid4())
        job = Job(
            id=jid,
            agent_name=agent_name,
            kind=kind,
            params=params,
            status="QUEUED",
            requested_by=requested_by,
            cost_usd=reserved_cost_usd,
            created_at=datetime.now(UTC),
        )
        self.jobs[jid] = job
        return job.model_copy()

    async def get(self, job_id: str) -> Job | None:
        job = self.jobs.get(job_id)
        return job.model_copy() if job is not None else None

    async def list_recent(self, limit: int) -> list[Job]:
        sorted_jobs = sorted(self.jobs.values(), key=lambda j: j.created_at, reverse=True)
        return [j.model_copy() for j in sorted_jobs[:limit]]

    async def mark_running(self, job_id: str) -> None:
        if job_id in self.jobs:
            self.jobs[job_id] = self.jobs[job_id].model_copy(
                update={"status": "RUNNING", "started_at": datetime.now(UTC)}
            )

    async def finish(
        self,
        job_id: str,
        *,
        status: JobStatus,
        result: dict[str, Any] | None,
        error: str | None,
        cost_usd: float,
    ) -> None:
        if job_id in self.jobs:
            self.jobs[job_id] = self.jobs[job_id].model_copy(
                update={
                    "status": status,
                    "result": result,
                    "error": error,
                    "cost_usd": round(cost_usd, 4),
                    "finished_at": datetime.now(UTC),
                }
            )

    async def has_active(self, kind: JobKind) -> bool:
        return any(j.kind == kind and j.status in ("QUEUED", "RUNNING") for j in self.jobs.values())

    async def spent_since(self, since: datetime) -> float:
        if since.tzinfo is None:
            since = since.replace(tzinfo=UTC)
        total = 0.0
        for job in self.jobs.values():
            created = job.created_at
            if created.tzinfo is None:
                created = created.replace(tzinfo=UTC)
            if created >= since:
                total += float(job.cost_usd or 0.0)
        return float(total)

    async def fail_unfinished(self, reason: str) -> int:
        self.fail_unfinished_count += 1
        count = 0
        now = datetime.now(UTC)
        for jid, job in list(self.jobs.items()):
            if job.status in ("QUEUED", "RUNNING"):
                self.jobs[jid] = job.model_copy(
                    update={"status": "FAILED", "error": reason, "finished_at": now}
                )
                count += 1
        return count

    def seed_job(self, job: Job) -> None:
        """Injecte directement un job pré-construit dans le magasin."""
        self.jobs[job.id] = job.model_copy()


# -----------------------------------------------------------------------------
# Constantes et utilitaires de test
# -----------------------------------------------------------------------------

TEST_SECRET = "x" * 32
AUTH_HEADERS = {"Authorization": f"Bearer {TEST_SECRET}"}


async def default_fake_hunt(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    return {"places_found": 5}, 0.0125


async def default_fake_generate(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    return {"slug": params.get("slug", "")}, 0.006


@asynccontextmanager
async def make_test_client(
    store: InMemoryJobStore | None = None,
    hunt_runner: Runner | None = None,
    generate_runner: Runner | None = None,
    score_lookup: Any = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, InMemoryJobStore]]:
    """Crée une instance de test avec son cycle de vie (lifespan) actif."""
    st = store if store is not None else InMemoryJobStore()
    hr = hunt_runner if hunt_runner is not None else default_fake_hunt
    gr = generate_runner if generate_runner is not None else default_fake_generate

    async def no_score(slug: str) -> int | None:  # aucun accès base dans les tests : score inconnu = pas de blocage
        return None

    app = create_app(store=st, hunt_runner=hr, generate_runner=gr, score_lookup=score_lookup or no_score)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            yield client, st


async def wait_for_job(store: InMemoryJobStore, job_id: str, timeout: float = 2.0) -> Job:
    """Attente active courte avec timeout jusqu'à un statut terminal."""

    async def _poll() -> Job:
        while True:
            job = await store.get(job_id)
            if job is not None and job.status in ("SUCCEEDED", "FAILED"):
                return job
            await asyncio.sleep(0.005)

    return await asyncio.wait_for(_poll(), timeout=timeout)


# -----------------------------------------------------------------------------
# Fixtures
# -----------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def configure_test_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    """Configure par défaut un secret valide pour tous les tests."""
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


# -----------------------------------------------------------------------------
# 1. GET /health -> 200 sans authentification
# -----------------------------------------------------------------------------


async def test_health_returns_200_without_auth() -> None:
    async with make_test_client() as (client, _):
        resp = await client.get("/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"
        assert resp.json()["config"] in ("complete", "incomplete")


async def test_health_returns_200_even_when_secret_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", "")
    get_settings.cache_clear()
    async with make_test_client() as (client, _):
        resp = await client.get("/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"
        assert resp.json()["config"] in ("complete", "incomplete")


# -----------------------------------------------------------------------------
# 2. Routes protégées : 401 si non auth / mauvais token ; 503 si secret absent
# -----------------------------------------------------------------------------

PROTECTED_ROUTES: list[tuple[str, str, dict[str, Any] | None]] = [
    ("POST", "/missions/hunt", {"niche": "boulangerie", "city": "Paris"}),
    ("POST", "/businesses/pain-chaud/generate", None),
    ("GET", "/jobs", None),
    ("GET", "/jobs/00000000-0000-0000-0000-000000000000", None),
]


@pytest.mark.parametrize("method,path,payload", PROTECTED_ROUTES)
async def test_protected_routes_without_auth_return_401(
    method: str, path: str, payload: dict[str, Any] | None
) -> None:
    async with make_test_client() as (client, _):
        resp = await client.request(method, path, json=payload)
        assert resp.status_code == 401
        assert resp.json()["detail"] == "Non autorisé"


@pytest.mark.parametrize("method,path,payload", PROTECTED_ROUTES)
async def test_protected_routes_with_invalid_token_return_401(
    method: str, path: str, payload: dict[str, Any] | None
) -> None:
    async with make_test_client() as (client, _):
        resp_wrong = await client.request(
            method, path, json=payload, headers={"Authorization": "Bearer bad-token"}
        )
        assert resp_wrong.status_code == 401
        assert resp_wrong.json()["detail"] == "Non autorisé"

        resp_basic = await client.request(
            method, path, json=payload, headers={"Authorization": "Basic something"}
        )
        assert resp_basic.status_code == 401
        assert resp_basic.json()["detail"] == "Non autorisé"


@pytest.mark.parametrize("method,path,payload", PROTECTED_ROUTES)
async def test_protected_routes_when_secret_unset_return_503(
    method: str, path: str, payload: dict[str, Any] | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", "")
    get_settings.cache_clear()
    async with make_test_client() as (client, _):
        # Sans en-tête
        resp = await client.request(method, path, json=payload)
        assert resp.status_code == 503
        assert "VITRO_DASHBOARD_API_SECRET non configuré" in resp.json()["detail"]

        # Même avec un en-tête Bearer
        resp_with_header = await client.request(
            method, path, json=payload, headers={"Authorization": "Bearer any-token"}
        )
        assert resp_with_header.status_code == 503
        assert "VITRO_DASHBOARD_API_SECRET non configuré" in resp_with_header.json()["detail"]


# -----------------------------------------------------------------------------
# 3. POST /missions/hunt valide -> 202, QUEUED, defaults, runner SUCCEEDED
# -----------------------------------------------------------------------------


async def test_hunt_valid_mission_success_flow() -> None:
    captured_params: dict[str, Any] | None = None
    expected_result = {"places_found": 8, "qualified": 4}
    expected_cost = 0.0450

    async def fake_hunt(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        nonlocal captured_params
        captured_params = params
        return expected_result, expected_cost

    async with make_test_client(hunt_runner=fake_hunt) as (client, store):
        headers = {**AUTH_HEADERS, "X-Vitro-Admin": "admin@vitro.test"}
        body = {"niche": "boulangerie", "city": "Nantes"}

        resp = await client.post("/missions/hunt", json=body, headers=headers)
        assert resp.status_code == 202

        data = resp.json()["job"]
        job_id = data["id"]
        assert data["agent_name"] == "HUNTER"
        assert data["kind"] == "HUNT"
        assert data["status"] == "QUEUED"
        assert data["requested_by"] == "admin@vitro.test"
        # Valeurs par défaut vérifiées
        assert data["params"] == {
            "niche": "boulangerie",
            "city": "Nantes",
            "max_places": 10,
            "generate": False,
        }

        # Attente de la fin de l'exécution
        job = await wait_for_job(store, job_id)
        assert captured_params == {
            "niche": "boulangerie",
            "city": "Nantes",
            "max_places": 10,
            "generate": False,
        }
        assert job.status == "SUCCEEDED"
        assert job.result == expected_result
        assert job.cost_usd == expected_cost
        assert job.error is None
        assert job.started_at is not None
        assert job.finished_at is not None


# -----------------------------------------------------------------------------
# 4. Runner qui lève une exception -> FAILED, error, coût réservé conservé, non RUNNING
# -----------------------------------------------------------------------------


async def test_hunt_runner_exception_marks_job_failed() -> None:
    async def failing_hunt(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        raise RuntimeError("Apify actor crashed: out of memory")

    async with make_test_client(hunt_runner=failing_hunt) as (client, store):
        resp = await client.post(
            "/missions/hunt",
            json={"niche": "plombier", "city": "Bordeaux"},
            headers=AUTH_HEADERS,
        )
        assert resp.status_code == 202
        job_id = resp.json()["job"]["id"]

        job = await wait_for_job(store, job_id)
        assert job.status == "FAILED"
        assert "Apify actor crashed: out of memory" in (job.error or "")
        # Le coût réservé (10 lieux x EST_COST_PER_PLACE) est conservé : une mission en échec a pu dépenser.
        assert job.cost_usd == pytest.approx(10 * EST_COST_PER_PLACE)
        assert job.result is None
        assert job.started_at is not None
        assert job.finished_at is not None
        assert not await store.has_active("HUNT")


# -----------------------------------------------------------------------------
# 5. Deuxième POST hunt pendant chasse active -> 409 ; generate en parallèle -> 202
# -----------------------------------------------------------------------------


async def test_concurrent_hunt_returns_409_while_generate_accepted() -> None:
    hunt_started = asyncio.Event()
    hunt_release = asyncio.Event()

    async def blocking_hunt(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        hunt_started.set()
        await hunt_release.wait()
        return {"done": True}, 0.01

    async def fast_generate(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        return {"slug": params["slug"], "site": "generated"}, 0.006

    async with make_test_client(
        hunt_runner=blocking_hunt, generate_runner=fast_generate
    ) as (client, store):
        # 1ère chasse lancée
        resp1 = await client.post(
            "/missions/hunt",
            json={"niche": "coiffeur", "city": "Rennes"},
            headers=AUTH_HEADERS,
        )
        assert resp1.status_code == 202
        job1_id = resp1.json()["job"]["id"]

        # Attendre que le runner soit effectivement entré dans la fonction
        await asyncio.wait_for(hunt_started.wait(), timeout=1.0)
        assert await store.has_active("HUNT")

        # 2ème chasse : doit être rejetée avec 409
        resp2 = await client.post(
            "/missions/hunt",
            json={"niche": "fleuriste", "city": "Brest"},
            headers=AUTH_HEADERS,
        )
        assert resp2.status_code == 409
        assert resp2.json()["detail"] == "Une mission de ce type est déjà en cours."

        # En parallèle, un generate_site doit être accepté avec 202 (autre kind)
        resp_gen = await client.post(
            "/businesses/salon-elise/generate",
            headers=AUTH_HEADERS,
        )
        assert resp_gen.status_code == 202
        job_gen_id = resp_gen.json()["job"]["id"]

        # Débloquer la chasse pour terminer proprement
        hunt_release.set()
        job1 = await wait_for_job(store, job1_id)
        job_gen = await wait_for_job(store, job_gen_id)

        assert job1.status == "SUCCEEDED"
        assert job_gen.status == "SUCCEEDED"


# -----------------------------------------------------------------------------
# 6. Contrôle de budget : dépensé aujourd'hui + estimation > budget -> 429
# -----------------------------------------------------------------------------


async def test_budget_rejection_and_acceptance_thresholds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Budget journalier fixé à 1.00 USD
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "1.00")
    get_settings.cache_clear()

    # Dépense préexistante aujourd'hui = 1.00 - 10 lieux estimés : la chasse de 10 lieux tombe pile à la limite
    store = InMemoryJobStore()
    today_job = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={},
        status="SUCCEEDED",
        cost_usd=1.00 - 10 * EST_COST_PER_PLACE,
        created_at=datetime.now(UTC),
    )
    store.seed_job(today_job)

    async with make_test_client(store=store) as (client, st):
        # Cas 1 : Juste sous/à la limite
        # max_places=10, generate=False -> estimation = 10 * EST_COST_PER_PLACE
        # dépensé + estimation = 1.000 <= 1.00 -> 202 ACCEPTED
        resp_ok = await client.post(
            "/missions/hunt",
            json={"niche": "boulangerie", "city": "Lille", "max_places": 10, "generate": False},
            headers=AUTH_HEADERS,
        )
        assert resp_ok.status_code == 202
        job_ok_id = resp_ok.json()["job"]["id"]
        await wait_for_job(st, job_ok_id)

        # Finir le job accepté avec cost_usd=0.0 pour préserver le montant dépensé
        await st.finish(job_ok_id, status="SUCCEEDED", result={}, error=None, cost_usd=0.0)

        # Cas 2 : Juste au-dessus de la limite
        # max_places=10, generate=True -> estimation = 10 * (EST_COST_PER_PLACE + EST_COST_PER_SITE)
        # dépensé + estimation > 1.00 -> 429 TOO MANY REQUESTS
        jobs_count_before = len(st.jobs)
        resp_over = await client.post(
            "/missions/hunt",
            json={"niche": "boulangerie", "city": "Lille", "max_places": 10, "generate": True},
            headers=AUTH_HEADERS,
        )
        assert resp_over.status_code == 429
        assert "Budget du jour dépassé" in resp_over.json()["detail"]
        # Aucune mission ne doit avoir été créée
        assert len(st.jobs) == jobs_count_before


# -----------------------------------------------------------------------------
# 7. Validation -> 422 : niche, max_places, champ inconnu
# -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload,description",
    [
        ({"niche": "a", "city": "Paris"}, "niche trop courte (1 car)"),
        ({"niche": "a" * 41, "city": "Paris"}, "niche trop longue (41 car)"),
        ({"niche": "a;b", "city": "Paris"}, "niche caractères interdits"),
        ({"niche": "coiffeur", "city": "Paris", "max_places": 0}, "max_places 0"),
        ({"niche": "coiffeur", "city": "Paris", "max_places": 51}, "max_places 51"),
        (
            {"niche": "coiffeur", "city": "Paris", "champ_inconnu": "invalide"},
            "champ inconnu dans le corps",
        ),
    ],
)
async def test_hunt_validation_errors(payload: dict[str, Any], description: str) -> None:
    async with make_test_client() as (client, _):
        resp = await client.post("/missions/hunt", json=payload, headers=AUTH_HEADERS)
        assert resp.status_code == 422, f"Échec attendu en 422 pour : {description}"


# -----------------------------------------------------------------------------
# 8. POST /businesses/atelier-lea/generate -> 202 ; slug invalide -> 404 ou 422
# -----------------------------------------------------------------------------


async def test_generate_site_valid_and_invalid_slug() -> None:
    async with make_test_client() as (client, store):
        # Valide
        resp = await client.post(
            "/businesses/atelier-lea/generate",
            headers={**AUTH_HEADERS, "X-Vitro-Admin": "editor@vitro.test"},
        )
        assert resp.status_code == 202
        job_data = resp.json()["job"]
        assert job_data["kind"] == "GENERATE_SITE"
        assert job_data["agent_name"] == "COPYWRITER"
        assert job_data["requested_by"] == "editor@vitro.test"
        assert job_data["params"] == {"slug": "atelier-lea"}

        await wait_for_job(store, job_data["id"])

        # Slug invalide : majuscule et underscore "Atelier_Lea"
        resp_invalid = await client.post(
            "/businesses/Atelier_Lea/generate",
            headers=AUTH_HEADERS,
        )
        assert resp_invalid.status_code in (404, 422)


# -----------------------------------------------------------------------------
# 9. GET /jobs : limit=0/101 -> 422, liste créée, 404 inconnu, 404/422 mal formé
# -----------------------------------------------------------------------------


async def test_jobs_endpoints_and_validation() -> None:
    store = InMemoryJobStore()
    job1 = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={"niche": "n1"},
        status="SUCCEEDED",
        created_at=datetime.now(UTC),
    )
    job2 = Job(
        id=str(uuid.uuid4()),
        agent_name="COPYWRITER",
        kind="GENERATE_SITE",
        params={"slug": "s2"},
        status="RUNNING",
        created_at=datetime.now(UTC),
    )
    store.seed_job(job1)
    store.seed_job(job2)

    async with make_test_client(store=store) as (client, _):
        # Validation query limit
        resp_limit_0 = await client.get("/jobs?limit=0", headers=AUTH_HEADERS)
        assert resp_limit_0.status_code == 422

        resp_limit_101 = await client.get("/jobs?limit=101", headers=AUTH_HEADERS)
        assert resp_limit_101.status_code == 422

        # Liste des jobs
        resp_list = await client.get("/jobs", headers=AUTH_HEADERS)
        assert resp_list.status_code == 200
        jobs_returned = resp_list.json()["jobs"]
        assert len(jobs_returned) == 2
        returned_ids = {j["id"] for j in jobs_returned}
        assert returned_ids == {job1.id, job2.id}

        # GET /jobs/<uuid inconnu> -> 404
        unknown_id = "00000000-0000-0000-0000-000000000000"
        resp_404 = await client.get(f"/jobs/{unknown_id}", headers=AUTH_HEADERS)
        assert resp_404.status_code == 404
        assert resp_404.json()["detail"] == "Mission introuvable"

        # GET /jobs/<id mal formé> -> 404 ou 422
        resp_malformed = await client.get("/jobs/not-a-valid-uuid", headers=AUTH_HEADERS)
        assert resp_malformed.status_code in (404, 422)


# -----------------------------------------------------------------------------
# 10. Lifespan : fail_unfinished appelé une fois au démarrage
# -----------------------------------------------------------------------------


async def test_lifespan_calls_fail_unfinished_on_startup() -> None:
    store = InMemoryJobStore()
    stale_queued = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={},
        status="QUEUED",
        created_at=datetime.now(UTC),
    )
    stale_running = Job(
        id=str(uuid.uuid4()),
        agent_name="COPYWRITER",
        kind="GENERATE_SITE",
        params={},
        status="RUNNING",
        created_at=datetime.now(UTC),
    )
    completed_job = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={},
        status="SUCCEEDED",
        created_at=datetime.now(UTC),
    )
    store.seed_job(stale_queued)
    store.seed_job(stale_running)
    store.seed_job(completed_job)

    assert store.fail_unfinished_count == 0

    async with make_test_client(store=store) as (_, st):
        # Au démarrage, fail_unfinished doit avoir été appelé une fois
        assert st.fail_unfinished_count == 1

        j_queued = await st.get(stale_queued.id)
        assert j_queued is not None
        assert j_queued.status == "FAILED"
        assert j_queued.error == "Serveur redémarré pendant la mission."
        assert j_queued.finished_at is not None

        j_running = await st.get(stale_running.id)
        assert j_running is not None
        assert j_running.status == "FAILED"
        assert j_running.error == "Serveur redémarré pendant la mission."
        assert j_running.finished_at is not None

        j_completed = await st.get(completed_job.id)
        assert j_completed is not None
        assert j_completed.status == "SUCCEEDED"


# -----------------------------------------------------------------------------
# Ajouts après relecture croisée (Claude) : réservation de budget et secret faible
# -----------------------------------------------------------------------------


async def test_running_mission_reservation_counts_against_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    # Budget : la chasse de 10 lieux réservée + 0,005 $ (moins qu'une génération).
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", f"{10 * EST_COST_PER_PLACE + 0.005:.4f}")
    get_settings.cache_clear()
    release = asyncio.Event()

    async def blocked_hunt(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
        await release.wait()
        return {"found": 0}, 0.05

    async with make_test_client(hunt_runner=blocked_hunt) as (client, store):
        # Chasse de 10 lieux : 10 x EST_COST_PER_PLACE réservés pendant qu'elle tourne.
        resp = await client.post("/missions/hunt", json={"niche": "boulangerie", "city": "Lyon"}, headers=AUTH_HEADERS)
        assert resp.status_code == 202
        hunt_id = resp.json()["job"]["id"]
        assert (await store.get(hunt_id)).cost_usd == pytest.approx(10 * EST_COST_PER_PLACE)

        # Réservation + génération estimée > budget : refusé alors que rien n'est encore « terminé ».
        resp = await client.post("/businesses/atelier-lea/generate", headers=AUTH_HEADERS)
        assert resp.status_code == 429

        # À la fin, le coût réel remplace la réservation et libère du budget.
        release.set()
        job = await wait_for_job(store, hunt_id)
        assert job.status == "SUCCEEDED" and job.cost_usd == pytest.approx(0.05)
        resp = await client.post("/businesses/atelier-lea/generate", headers=AUTH_HEADERS)
        assert resp.status_code == 202


@pytest.mark.parametrize("weak_secret", ["", "court"])
async def test_empty_or_weak_secret_never_authenticates(weak_secret: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", weak_secret)
    get_settings.cache_clear()
    async with make_test_client() as (client, store):
        resp = await client.get("/jobs", headers={"Authorization": f"Bearer {weak_secret}"})
        assert resp.status_code == 503
        resp = await client.post("/missions/hunt", json={"niche": "boulangerie", "city": "Lyon"},
                                 headers={"Authorization": f"Bearer {weak_secret}"})
        assert resp.status_code == 503
        assert store.jobs == {}


async def test_typographic_apostrophe_is_accepted() -> None:
    async with make_test_client() as (client, _):
        resp = await client.post("/missions/hunt", json={"niche": "boulangerie", "city": "L’Isle-d’Abeau"},
                                 headers=AUTH_HEADERS)
        assert resp.status_code == 202


async def test_budget_endpoint_reports_spent_and_remaining(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "1.00")
    get_settings.cache_clear()
    store = InMemoryJobStore()
    store.seed_job(Job(id=str(uuid.uuid4()), agent_name="HUNTER", kind="HUNT", params={}, status="SUCCEEDED",
                       cost_usd=0.25, created_at=datetime.now(UTC)))
    async with make_test_client(store=store) as (client, _):
        assert (await client.get("/budget")).status_code == 401
        resp = await client.get("/budget", headers=AUTH_HEADERS)
        assert resp.status_code == 200
        assert resp.json() == {"budget_usd": 1.0, "spent_today_usd": 0.25, "remaining_usd": 0.75}


# --- RGPD : prospects purgeables -------------------------------------------------


async def test_rgpd_purgeable_requires_auth_and_returns_count(monkeypatch: pytest.MonkeyPatch) -> None:
    from scripts import purge_prospects

    async def fake_count() -> int:
        return 7

    async def fake_quotes() -> int:
        return 4

    monkeypatch.setattr(purge_prospects, "count_purgeable", fake_count)
    monkeypatch.setattr(purge_prospects, "count_expired_quotes", fake_quotes)
    async with make_test_client() as (client, _):
        assert (await client.get("/rgpd/purgeable")).status_code == 401
        resp = await client.get("/rgpd/purgeable", headers=AUTH_HEADERS)
        assert resp.status_code == 200 and resp.json() == {"count": 7, "expiredQuotes": 4}
