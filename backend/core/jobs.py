"""Missions (table ``agent_jobs``) lancées depuis le dashboard et exécutées en arrière-plan.

Le stockage passe par le protocole ``JobStore`` : Supabase en production, une
implémentation en mémoire dans les tests.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel
from supabase import AsyncClient

from core.database import fetch_all

JobKind = Literal["HUNT", "GENERATE_SITE", "OUTREACH", "EDIT_SITE", "CALL_SUMMARY", "SANDBOX", "ADD_BUSINESS", "PLACE_SEARCH"]
JobStatus = Literal["QUEUED", "RUNNING", "SUCCEEDED", "FAILED"]


class Job(BaseModel):
    id: str
    agent_name: str
    kind: JobKind
    params: dict[str, Any]
    status: JobStatus
    result: dict[str, Any] | None = None
    error: str | None = None
    cost_usd: float = 0.0
    requested_by: str | None = None
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None


class JobStore(Protocol):
    async def create(
        self, *, agent_name: str, kind: JobKind, params: dict[str, Any], requested_by: str | None,
        reserved_cost_usd: float,
    ) -> Job: ...
    async def get(self, job_id: str) -> Job | None: ...
    async def list_recent(self, limit: int) -> list[Job]: ...
    async def mark_running(self, job_id: str) -> None: ...
    async def finish(
        self, job_id: str, *, status: JobStatus, result: dict[str, Any] | None, error: str | None, cost_usd: float
    ) -> None: ...
    async def has_active(self, kind: JobKind) -> bool: ...
    async def spent_since(self, since: datetime) -> float: ...
    async def fail_unfinished(self, reason: str) -> int: ...
    async def recent_finished(self, agent_name: str, limit: int) -> list[Job]: ...
    async def count_merchant_photos(self, slug: str, since: datetime) -> int: ...


def _now() -> str:
    return datetime.now(UTC).isoformat()


class SupabaseJobStore:
    def __init__(self, db: AsyncClient) -> None:
        self._db = db

    async def create(
        self, *, agent_name: str, kind: JobKind, params: dict[str, Any], requested_by: str | None,
        reserved_cost_usd: float,
    ) -> Job:
        # cost_usd = coût RÉSERVÉ (estimation) tant que la mission tourne, remplacé par le coût réel à la fin :
        # le contrôle de budget compte ainsi les missions en cours.
        row = {"agent_name": agent_name, "kind": kind, "params": params, "requested_by": requested_by,
               "cost_usd": round(reserved_cost_usd, 4)}
        data = (await self._db.table("agent_jobs").insert(row).execute()).data
        return Job.model_validate(data[0])

    async def get(self, job_id: str) -> Job | None:
        data = (await self._db.table("agent_jobs").select("*").eq("id", job_id).limit(1).execute()).data
        return Job.model_validate(data[0]) if data else None

    async def list_recent(self, limit: int) -> list[Job]:
        data = (
            await self._db.table("agent_jobs").select("*").order("created_at", desc=True).limit(limit).execute()
        ).data
        return [Job.model_validate(row) for row in data]

    async def mark_running(self, job_id: str) -> None:
        await self._db.table("agent_jobs").update({"status": "RUNNING", "started_at": _now()}).eq("id", job_id).execute()

    async def finish(
        self, job_id: str, *, status: JobStatus, result: dict[str, Any] | None, error: str | None, cost_usd: float
    ) -> None:
        await self._db.table("agent_jobs").update(
            {"status": status, "result": result, "error": error, "cost_usd": round(cost_usd, 4), "finished_at": _now()}
        ).eq("id", job_id).execute()

    async def has_active(self, kind: JobKind) -> bool:
        data = (
            await self._db.table("agent_jobs")
            .select("id")
            .eq("kind", kind)
            .in_("status", ["QUEUED", "RUNNING"])
            .limit(1)
            .execute()
        ).data
        return bool(data)

    async def spent_since(self, since: datetime) -> float:
        """Dépenses depuis ``since`` : missions (coût réel ou réservé) + discussions avec les agents."""
        iso = since.isoformat()
        jobs = await fetch_all(self._db.table("agent_jobs").select("id,cost_usd").gte("created_at", iso), "created_at", "id")
        chats = await fetch_all(
            self._db.table("agent_messages").select("id,cost_usd").gte("created_at", iso), "created_at", "id"
        )
        return float(sum(float(row["cost_usd"] or 0) for row in [*jobs, *chats]))

    async def fail_unfinished(self, reason: str) -> int:
        data = (
            await self._db.table("agent_jobs")
            .update({"status": "FAILED", "error": reason, "finished_at": _now()})
            .in_("status", ["QUEUED", "RUNNING"])
            .execute()
        ).data
        return len(data)

    async def count_merchant_photos(self, slug: str, since: datetime) -> int:
        """Photos envoyées par le commerçant (params.source = « merchant ») depuis ``since``, tous statuts confondus."""
        res = (
            await self._db.table("agent_jobs")
            .select("id", count="exact")
            .eq("kind", "EDIT_SITE")
            .eq("params->>source", "merchant")
            .eq("params->>slug", slug)
            .not_.is_("params->>photo", "null")
            .gte("created_at", since.isoformat())
            .limit(1)
            .execute()
        )
        return int(res.count or 0)

    async def recent_finished(self, agent_name: str, limit: int) -> list[Job]:
        """Derniers jobs terminés (SUCCEEDED/FAILED) d'un agent, du plus récent au plus ancien."""
        data = (
            await self._db.table("agent_jobs")
            .select("*")
            .eq("agent_name", agent_name)
            .neq("kind", "SANDBOX")  # un essai de consignes ne compte jamais pour le coupe-circuit
            .in_("status", ["SUCCEEDED", "FAILED"])
            .order("finished_at", desc=True)
            .limit(limit)
            .execute()
        ).data
        return [Job.model_validate(row) for row in data]
