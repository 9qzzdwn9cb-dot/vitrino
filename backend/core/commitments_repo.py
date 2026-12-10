"""Accès base des délais promis (table ``commitments``) + lectures annexes (commerce, message)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, NamedTuple, Protocol

from core.commitments import Commitment
from core.database import fetch_all

ID_BATCH = 100
_COLUMNS = "id,business_id,kind,received_at,due_at,note,message_id,done_at,warned_at,overdue_notified_at,created_at"


class BusinessInfo(NamedTuple):
    name: str
    plan: str | None


class MessageInfo(NamedTuple):
    business_id: str | None
    direction: str


class CommitmentsStore(Protocol):
    async def list_items(self, business_id: str | None, done_since: datetime) -> list[Commitment]: ...
    async def list_open(self) -> list[Commitment]: ...
    async def list_modifications(self, business_id: str, since: datetime) -> list[Commitment]: ...
    async def get(self, commitment_id: str) -> Commitment | None: ...
    async def create(self, c: Commitment) -> Commitment: ...
    async def mark_done(self, commitment_id: str, done_at: datetime) -> bool: ...
    async def delete(self, commitment_id: str, created_after: datetime) -> bool: ...
    async def try_mark_warned(self, commitment_id: str, at: datetime) -> bool: ...
    async def try_mark_overdue(self, commitment_id: str, at: datetime) -> bool: ...
    async def get_business(self, business_id: str) -> BusinessInfo | None: ...
    async def get_message(self, message_id: str) -> MessageInfo | None: ...


def _sort(rows: list[Commitment]) -> list[Commitment]:
    return sorted(rows, key=lambda c: (c.due_at, c.id))


class MemoryCommitmentsStore:
    """Stockage en mémoire (tests, aucune base branchée)."""

    def __init__(self) -> None:
        self.rows: dict[str, Commitment] = {}
        self.businesses: dict[str, BusinessInfo] = {}
        self.messages: dict[str, MessageInfo] = {}
        self.fail_reads = False

    def _named(self, c: Commitment) -> Commitment:
        info = self.businesses.get(c.business_id) if c.business_id else None
        return c.model_copy(update={"business_name": info.name if info else None})

    async def list_items(self, business_id: str | None, done_since: datetime) -> list[Commitment]:
        rows = [
            c for c in self.rows.values()
            if (c.done_at is None or c.done_at >= done_since) and (business_id is None or c.business_id == business_id)
        ]
        return [self._named(c) for c in _sort(rows)]

    async def list_open(self) -> list[Commitment]:
        if self.fail_reads:
            raise RuntimeError("base illisible")
        return [self._named(c) for c in _sort([c for c in self.rows.values() if c.done_at is None])]

    async def list_modifications(self, business_id: str, since: datetime) -> list[Commitment]:
        return [c for c in self.rows.values() if c.kind == "MODIFICATION" and c.business_id == business_id and c.received_at >= since]

    async def get(self, commitment_id: str) -> Commitment | None:
        c = self.rows.get(commitment_id)
        return self._named(c) if c else None

    async def create(self, c: Commitment) -> Commitment:
        c = c.model_copy(update={"id": c.id or str(uuid.uuid4())})
        self.rows[c.id] = c
        return self._named(c)

    async def mark_done(self, commitment_id: str, done_at: datetime) -> bool:
        c = self.rows.get(commitment_id)
        if c is None or c.done_at is not None:
            return False
        self.rows[commitment_id] = c.model_copy(update={"done_at": done_at})
        return True

    async def delete(self, commitment_id: str, created_after: datetime) -> bool:
        c = self.rows.get(commitment_id)
        if c is None or c.done_at is not None or c.created_at <= created_after:
            return False
        del self.rows[commitment_id]
        return True

    async def try_mark_warned(self, commitment_id: str, at: datetime) -> bool:
        c = self.rows.get(commitment_id)
        if c is None or c.warned_at is not None:
            return False
        self.rows[commitment_id] = c.model_copy(update={"warned_at": at})
        return True

    async def try_mark_overdue(self, commitment_id: str, at: datetime) -> bool:
        c = self.rows.get(commitment_id)
        if c is None or c.overdue_notified_at is not None:
            return False
        self.rows[commitment_id] = c.model_copy(update={"overdue_notified_at": at})
        return True

    async def get_business(self, business_id: str) -> BusinessInfo | None:
        return self.businesses.get(business_id)

    async def get_message(self, message_id: str) -> MessageInfo | None:
        return self.messages.get(message_id)


class SupabaseCommitmentsStore:
    def __init__(self, db: Any) -> None:
        self._db = db

    async def _names(self, rows: list[dict[str, Any]]) -> list[Commitment]:
        ids = sorted({r["business_id"] for r in rows if r.get("business_id")})
        names: dict[str, str] = {}
        for i in range(0, len(ids), ID_BATCH):
            for b in await fetch_all(self._db.table("businesses").select("id,name").in_("id", ids[i : i + ID_BATCH]), "id"):
                names[b["id"]] = b["name"]
        return [Commitment(**r, business_name=names.get(r["business_id"]) if r.get("business_id") else None) for r in rows]

    async def list_items(self, business_id: str | None, done_since: datetime) -> list[Commitment]:
        query = self._db.table("commitments").select(_COLUMNS).or_(f"done_at.is.null,done_at.gte.{done_since.isoformat()}")
        if business_id is not None:
            query = query.eq("business_id", business_id)
        return await self._names(await fetch_all(query, "due_at", "id"))

    async def list_open(self) -> list[Commitment]:
        return await self._names(await fetch_all(self._db.table("commitments").select(_COLUMNS).is_("done_at", "null"), "due_at", "id"))

    async def list_modifications(self, business_id: str, since: datetime) -> list[Commitment]:
        query = (
            self._db.table("commitments").select(_COLUMNS)
            .eq("business_id", business_id).eq("kind", "MODIFICATION").gte("received_at", since.isoformat())
        )
        return [Commitment(**r) for r in await fetch_all(query, "received_at", "id")]

    async def get(self, commitment_id: str) -> Commitment | None:
        rows = (await self._db.table("commitments").select(_COLUMNS).eq("id", commitment_id).limit(1).execute()).data
        return (await self._names(rows))[0] if rows else None

    async def create(self, c: Commitment) -> Commitment:
        row = {
            "business_id": c.business_id, "kind": c.kind, "received_at": c.received_at.isoformat(),
            "due_at": c.due_at.isoformat(), "note": c.note, "message_id": c.message_id,
        }
        data = (await self._db.table("commitments").insert(row).execute()).data
        return (await self._names(data))[0]

    async def _conditional(self, commitment_id: str, column: str, at: datetime) -> bool:
        """UPDATE … WHERE colonne IS NULL : une seule ligne change, même avec deux processus."""
        data = (
            await self._db.table("commitments").update({column: at.isoformat()})
            .eq("id", commitment_id).is_(column, "null").execute()
        ).data
        return bool(data)

    async def mark_done(self, commitment_id: str, done_at: datetime) -> bool:
        return await self._conditional(commitment_id, "done_at", done_at)

    async def delete(self, commitment_id: str, created_after: datetime) -> bool:
        data = (
            await self._db.table("commitments").delete()
            .eq("id", commitment_id).is_("done_at", "null").gt("created_at", created_after.isoformat()).execute()
        ).data
        return bool(data)

    async def try_mark_warned(self, commitment_id: str, at: datetime) -> bool:
        return await self._conditional(commitment_id, "warned_at", at)

    async def try_mark_overdue(self, commitment_id: str, at: datetime) -> bool:
        return await self._conditional(commitment_id, "overdue_notified_at", at)

    async def get_business(self, business_id: str) -> BusinessInfo | None:
        rows = (await self._db.table("businesses").select("name,plan").eq("id", business_id).limit(1).execute()).data
        return BusinessInfo(rows[0]["name"], rows[0].get("plan")) if rows else None

    async def get_message(self, message_id: str) -> MessageInfo | None:
        rows = (await self._db.table("messages").select("business_id,direction").eq("id", message_id).limit(1).execute()).data
        return MessageInfo(rows[0].get("business_id"), rows[0]["direction"]) if rows else None
