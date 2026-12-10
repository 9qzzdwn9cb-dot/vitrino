"""Purge des anciens clients (3 ans : archive de preuve ; 5 ans : suppression) et des engagements clos (faux client)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

import pytest

from scripts import purge_clients as pc
from scripts import purge_prospects as pp

NOW = datetime(2031, 6, 15, 12, 0, tzinfo=UTC)


class Res:
    def __init__(self, data: Any) -> None:
        self.data = data


class Q:
    def __init__(self, db: Db, name: str) -> None:
        self.db, self.name, self.op, self.arg, self.f = db, name, "select", None, []

    def select(self, *_: Any) -> Q: return self
    def order(self, *_: Any) -> Q: return self
    def range(self, *_: Any) -> Q: return self
    def in_(self, c: str, v: Any) -> Q: return self._add(c, "in", list(v))
    def eq(self, c: str, v: Any) -> Q: return self._add(c, "eq", v)
    def lt(self, c: str, v: Any) -> Q: return self._add(c, "lt", v)

    def _add(self, c: str, op: str, v: Any) -> Q:
        self.f.append((c, op, v))
        return self

    def update(self, row: dict[str, Any]) -> Q:
        self.op, self.arg = "update", row
        return self

    def delete(self) -> Q:
        self.op = "delete"
        return self

    def insert(self, row: dict[str, Any]) -> Q:
        self.op, self.arg = "insert", row
        return self

    def match(self, row: dict[str, Any]) -> bool:
        for c, op, v in self.f:
            x = row.get(c)
            if op == "eq" and x != v: return False
            if op == "in" and x not in v: return False
            if op == "lt" and (x is None or not x < v): return False
        return True

    async def execute(self) -> Res:
        if self.name in self.db.fail_tables and self.op != "select":
            raise RuntimeError("boom Zorglub")
        rows = self.db.tables.setdefault(self.name, [])
        if self.op == "insert":
            rows.append({"id": f"new{len(rows)}", "created_at": NOW.isoformat(), **self.arg})
            return Res([self.arg])
        hit = [r for r in rows if self.match(r)]
        if self.op == "update":
            if self.name == "commitments" and self.arg.get("business_id", "x") is None and not self.db.migration_032:
                raise RuntimeError("violates check constraint commitments_check")
            for r in hit:
                r.update(self.arg)
            return Res([{"id": r["id"]} for r in hit])
        if self.op == "delete":
            self.db.tables[self.name] = [r for r in rows if not self.match(r)]
            if self.name == "businesses":  # cascade
                gone = {r["id"] for r in hit}
                for t, trows in self.db.tables.items():
                    if t != "businesses":
                        self.db.tables[t] = [r for r in trows if r.get("business_id") not in gone]
            return Res([{"id": r.get("id")} for r in hit])
        return Res([dict(r) for r in hit])


class Bucket:
    def __init__(self, db: Db) -> None: self.db = db
    async def list(self, *_: Any) -> list[dict[str, str]]: return []
    async def remove(self, paths: list[str]) -> None: self.db.removed += paths


class Storage:
    def __init__(self, db: Db) -> None: self.db = db
    def from_(self, _: str) -> Bucket: return Bucket(self.db)


def biz(i: str, ended: str, status: str = "CHURNED") -> dict[str, Any]:
    return {"id": i, "slug": f"slug-{i}", "name": f"Zorglub {i}", "status": status, "status_changed_at": ended,
            "contact_name": "Mme Zorglub", "best_time": "matin", "tags": ["vip"]}


class Db:
    def __init__(self) -> None:
        self.tables: dict[str, list[dict[str, Any]]] = {
            "businesses": [
                biz("recent", "2029-01-01T00:00:00+00:00"),        # 2 ans et demi : rien
                biz("three", "2028-06-15T12:00:00+00:00"),         # 3 ans pile : archivage
                biz("five", "2026-06-15T12:00:00+00:00"),          # 5 ans pile : suppression
                biz("active", "2020-01-01T00:00:00+00:00", "ACTIVE"),
            ],
            "follow_ups": [{"id": "f1", "business_id": "three"}, {"id": "f2", "business_id": "recent"}],
            "client_facts": [{"id": "c1", "business_id": "three"}],
            "agent_tasks": [{"id": "t1", "business_id": "three"}],
            "crm_events": [{"id": "e1", "business_id": "three", "kind": "CALL", "content": "appel"}],
            "messages": [{"id": "m1", "business_id": "five"}],
            "commitments": [
                {"id": "r1", "business_id": "five", "kind": "RIGHTS_REQUEST", "note": "accès", "message_id": "m1",
                 "done_at": "2027-01-01T00:00:00+00:00"},
                {"id": "x1", "business_id": "five", "kind": "MODIFICATION", "note": None, "message_id": None,
                 "done_at": "2026-01-01T00:00:00+00:00"},
                {"id": "old", "business_id": None, "kind": "DATA_BREACH", "note": None, "message_id": None,
                 "done_at": "2026-06-01T00:00:00+00:00"},
                {"id": "young", "business_id": None, "kind": "DATA_BREACH", "note": None, "message_id": None,
                 "done_at": "2026-07-01T00:00:00+00:00"},
                {"id": "open", "business_id": "active", "kind": "RIGHTS_REQUEST", "note": None, "message_id": None,
                 "done_at": None},
            ],
        }
        self.migration_032 = True
        self.fail_tables: set[str] = set()
        self.removed: list[str] = []
        self.storage = Storage(self)

    def table(self, name: str) -> Q: return Q(self, name)

    def ids(self, table: str) -> set[str]:
        return {r["id"] for r in self.tables[table]}


def test_actions_by_age() -> None:
    assert pc.client_action(biz("a", "2028-06-15T12:00:00+00:00"), NOW) == "archive"
    assert pc.client_action(biz("a", "2028-06-15T12:00:01+00:00"), NOW) is None
    assert pc.client_action(biz("a", "2026-06-15T12:00:00+00:00"), NOW) == "delete"
    assert pc.client_action(biz("a", "2026-06-15T12:00:01+00:00"), NOW) == "archive"
    assert pc.client_action(biz("a", "2020-01-01T00:00:00+00:00", "ACTIVE"), NOW) is None
    assert pc.client_action(biz("a", "2020-01-01T00:00:00+00:00", "PAST_DUE"), NOW) is None
    assert pc.client_action({"status": "CHURNED", "status_changed_at": None}, NOW) is None


async def test_simulation_changes_nothing() -> None:
    db = Db()
    targets, closed = await pc.purge_ex_clients(db, NOW, apply=False)
    assert {(t["id"], t["action"]) for t in targets} == {("three", "archive"), ("five", "delete")}
    assert closed == 1
    assert len(db.tables["businesses"]) == 4 and "f1" in db.ids("follow_ups") and "old" in db.ids("commitments")


async def test_apply_archives_then_deletes() -> None:
    db = Db()
    targets, closed = await pc.purge_ex_clients(db, NOW, apply=True)
    assert not any(t.get("failed") for t in targets)
    three = next(b for b in db.tables["businesses"] if b["id"] == "three")
    assert three["contact_name"] is None and three["best_time"] is None and three["tags"] == []
    assert db.ids("follow_ups") == {"f2"} and db.tables["client_facts"] == [] and db.tables["agent_tasks"] == []
    assert "e1" in db.ids("crm_events")  # le journal CRM est gardé comme preuve
    assert any(e["content"] == pc.NOTE_ARCHIVED and e["business_id"] == "three" for e in db.tables["crm_events"])
    assert "five" not in db.ids("businesses") and db.tables["messages"] == []
    r1 = next(c for c in db.tables["commitments"] if c["id"] == "r1")
    assert r1["business_id"] is None and r1["message_id"] is None
    assert r1["note"] == "Commerce supprimé : Zorglub five — accès"
    assert "x1" not in db.ids("commitments")  # parti avec la fiche
    assert closed == 1 and "old" not in db.ids("commitments") and {"young", "open"} <= db.ids("commitments")
    assert {"recent", "active"} <= db.ids("businesses")


async def test_archived_once_only() -> None:
    db = Db()
    await pc.purge_ex_clients(db, NOW, apply=True)
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=True)
    assert targets == []


async def test_failed_note_is_retried_next_day() -> None:
    db = Db()
    db.fail_tables = {"crm_events"}
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=True)
    assert next(t for t in targets if t["id"] == "three")["failed"]
    db.fail_tables = set()
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=True)
    assert [t["id"] for t in targets] == ["three"] and targets[0].get("archived")


async def test_without_migration_032_nothing_is_deleted() -> None:
    db = Db()
    db.migration_032 = False
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=True)
    assert next(t for t in targets if t["id"] == "five")["failed"]
    assert "five" in db.ids("businesses") and "r1" in db.ids("commitments")


async def test_resubscribed_between_selection_and_write_is_skipped() -> None:
    db = Db()
    rows = await pc.select_ex_clients(db, await pc.load_ex_clients(db), NOW)
    for b in db.tables["businesses"]:
        if b["id"] in ("three", "five"):
            b["status"] = "ACTIVE"
    for row in rows:
        await (pc.delete_ex_client if row["action"] == "delete" else pc.archive_ex_client)(db, row, NOW)
        assert row["error"].startswith("ignoré")
    assert len(db.tables["businesses"]) == 4 and "f1" in db.ids("follow_ups")


async def test_guard_blocks_everything() -> None:
    db = Db()
    with pytest.raises(pc.ClientGuardError):
        await pc.purge_ex_clients(db, NOW, apply=True, max_clients=1)
    assert len(db.tables["businesses"]) == 4 and "old" in db.ids("commitments")


async def test_missing_optional_table_is_ignored(monkeypatch: pytest.MonkeyPatch) -> None:
    db = Db()
    db.fail_tables = {"merchant_links"}
    monkeypatch.setattr(pc, "is_missing_table", lambda exc: "boom" in str(exc))
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=True)
    assert not any(t.get("failed") for t in targets)


async def test_rearchived_after_coming_back_and_leaving_again() -> None:
    db = Db()
    three = next(b for b in db.tables["businesses"] if b["id"] == "three")
    db.tables["crm_events"].append({"id": "n0", "business_id": "three", "kind": "NOTE", "content": pc.NOTE_ARCHIVED,
                                    "created_at": "2027-01-01T00:00:00+00:00"})  # archivé lors d'un départ antérieur
    three["status_changed_at"] = "2028-06-01T00:00:00+00:00"  # revenu puis reparti après cette note
    targets, _ = await pc.purge_ex_clients(db, NOW, apply=False)
    assert ("three", "archive") in {(t["id"], t["action"]) for t in targets}


async def test_closed_commitments_cap() -> None:
    db = Db()
    for i in range(51):
        db.tables["commitments"].append({"id": f"b{i}", "business_id": None, "kind": "DATA_BREACH", "note": None,
                                         "message_id": None, "done_at": "2020-01-01T00:00:00+00:00"})
    with pytest.raises(pc.ClientGuardError):
        await pc.purge_closed_commitments(db, NOW, apply=True)
    assert len(db.tables["commitments"]) == 56
    assert await pc.purge_closed_commitments(db, NOW, apply=True, max_closed=None) == 52


def test_rights_note_is_bounded() -> None:
    assert pc.rights_note("A", None) == "Commerce supprimé : A"
    assert len(pc.rights_note("A" * 600, "n")) == 500


async def test_summary_logs_no_personal_data(capsys: pytest.CaptureFixture[str],
                                             caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    db = Db()
    db.fail_tables = {"follow_ups"}
    targets, closed = await pc.purge_ex_clients(db, NOW, apply=True, summary=True)
    assert pc.print_ex_clients(targets, closed, apply=True, summary=True) == 1
    text = capsys.readouterr().out + caplog.text
    assert "Zorglub" not in text and "slug-" not in text and "boom" not in text
    assert "anciens clients supprimés (5 ans) : 1" in text and "demandes de droits conservées sans fiche : 1" in text


def test_main_runs_phase_4(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    db = Db()

    async def get() -> Db:
        return db

    async def nothing(*_: Any, **__: Any) -> Any:
        return []

    async def no_quotes(*_: Any, **__: Any) -> int:
        return 0

    monkeypatch.setattr(pp, "get_supabase", get)
    monkeypatch.setattr(pp, "purge", nothing)
    monkeypatch.setattr(pp, "purge_quote_requests", no_quotes)
    monkeypatch.setattr(pp, "purge_sites", nothing)
    for b in db.tables["businesses"]:
        if b["id"] in ("three", "five"):
            b["status_changed_at"] = "2015-01-01T00:00:00+00:00"  # échu quelle que soit la date du jour
    with pytest.raises(SystemExit) as exc:
        pp.main(["--apply", "--summary", "--max-clients", "1"])
    assert exc.value.code == 3
    assert "garde-fou anciens clients" in capsys.readouterr().out
    assert len(db.tables["businesses"]) == 4
