"""Purge des messages de contact (contact_requests) : simulation, suppression par lots, table absente."""

from __future__ import annotations

from typing import Any

import pytest

from scripts import purge_prospects as pp
from tests.test_purge import NOW, Db, Q


class ContactQ(Q):
    async def execute(self) -> Any:
        db: CDb = self.db  # type: ignore[assignment]
        if self.name == "contact_requests":
            if db.missing:
                raise RuntimeError('relation "public.contact_requests" does not exist (42P01)')
            if self.op == "delete":
                db.batches.append(list(self.flt["in_id"]))
                return type("R", (), {"data": []})()
            return type("R", (), {"data": [{"id": c} for c in db.contacts]})()
        return await Q.execute(self)


class CDb(Db):
    def __init__(self, count: int = 3, missing: bool = False) -> None:
        super().__init__()
        self.contacts = [f"c{i}" for i in range(count)]
        self.batches: list[list[str]] = []
        self.missing = missing

    def table(self, name: str) -> Q:
        return ContactQ(self, name)


async def test_simulation_counts_without_deleting() -> None:
    db = CDb(3)
    assert await pp.purge_contact_requests(db, NOW, apply=False) == 3  # type: ignore[arg-type]
    assert db.batches == []


async def test_apply_deletes_by_batches_of_100() -> None:
    db = CDb(250)
    assert await pp.purge_contact_requests(db, NOW, apply=True) == 250  # type: ignore[arg-type]
    assert [len(b) for b in db.batches] == [100, 100, 50]


async def test_missing_table_is_ignored() -> None:
    db = CDb(missing=True)
    assert await pp.purge_contact_requests(db, NOW, apply=True) == 0  # type: ignore[arg-type]


async def test_other_errors_are_raised() -> None:
    class Boom(CDb):
        def table(self, name: str) -> Q:
            raise RuntimeError("connexion perdue")

    with pytest.raises(RuntimeError):
        await pp.purge_contact_requests(Boom(), NOW, apply=False)  # type: ignore[arg-type]
