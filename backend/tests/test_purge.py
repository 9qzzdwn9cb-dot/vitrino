"""Purge RGPD : sélection pure, conservation des oppositions, simulation / application."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from scripts import purge_prospects as pp

NOW = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)
OLD = datetime(2025, 11, 1, tzinfo=UTC)


def row(status: str = "SCRAPED", **kw: Any) -> dict[str, Any]:
    base: dict[str, Any] = {"id": "b1", "slug": "s", "name": "N", "status": status, "phone": "+33612345678",
                            "siret": "12345678900011", "created_at": OLD, "status_changed_at": OLD, "messages": []}
    base.update(kw)
    return base


def test_exactly_12_months_is_kept_older_is_purged() -> None:
    exact = datetime(2025, 11, 22, 12, 0, tzinfo=UTC)
    assert pp.select_purgeable([row(created_at=exact, status_changed_at=exact)], NOW) == []
    just_older = datetime(2025, 11, 22, 11, 59, tzinfo=UTC)
    assert len(pp.select_purgeable([row(created_at=just_older, status_changed_at=just_older)], NOW)) == 1


@pytest.mark.parametrize("status", ["ACTIVE", "TRIAL", "PAST_DUE", "CHURNED"])
def test_clients_never_purged(status: str) -> None:
    assert pp.select_purgeable([row(status)], NOW) == []


@pytest.mark.parametrize("key", ["last_message_at", "last_event_at", "last_visit_at", "last_follow_up_at"])
def test_recent_activity_protects(key: str) -> None:
    assert pp.select_purgeable([row(**{key: datetime(2026, 5, 1, tzinfo=UTC)})], NOW) == []


def test_status_changed_recently_protects() -> None:
    assert pp.select_purgeable([row(status_changed_at="2026-10-01T00:00:00+00:00")], NOW) == []


def test_feb_29_cutoff() -> None:
    assert pp.months_before(datetime(2028, 2, 29, tzinfo=UTC), 12) == datetime(2027, 2, 28, tzinfo=UTC)


def test_reasons() -> None:
    stop = row(messages=[{"direction": "OUTBOUND", "content": "Bonjour"}, {"direction": "INBOUND", "content": "STOP"}])
    sent = row(messages=[{"direction": "OUTBOUND", "content": "Bonjour"}])
    never = row()
    discarded = row("DISCARDED", events=[{"kind": "NOTE", "content": "Appel : il demande de ne plus le contacter, STOP"}])
    reasons = [r["dnc_reason"] for r in pp.select_purgeable([stop, sent, never, discarded], NOW)]
    assert reasons == ["OPT_OUT", "CONTACTED", None, "OPT_OUT"]


def test_ex_client_never_purged() -> None:
    assert pp.select_purgeable([row("DISCARDED", was_client=True)], NOW) == []
    assert pp.select_purgeable([row("DISCARDED", stripe_customer_id="cus_1")], NOW) == []


def test_reasons_events() -> None:
    note_stop = row("SCRAPED", events=[{"kind": "NOTE", "content": "stop"}])
    call = row(events=[{"kind": "CALL", "content": "appelé, répondeur"}])
    note = row(events=[{"kind": "NOTE", "content": "à revoir"}])
    reasons = [r["dnc_reason"] for r in pp.select_purgeable([note_stop, call, note], NOW)]
    assert reasons == ["OPT_OUT", "CONTACTED", None]


class Q:
    def __init__(self, db: "Db", name: str) -> None:
        self.db, self.name, self.op, self.arg, self.flt = db, name, "select", None, {}

    def select(self, *_: Any) -> "Q": return self
    def in_(self, col: str, vals: Any) -> "Q":
        self.flt[f"in_{col}"] = vals
        return self
    def order(self, *_: Any) -> "Q": return self
    def range(self, *_: Any) -> "Q": return self
    def lt(self, *_: Any) -> "Q":
        self.flt["lt"] = True
        return self
    def eq(self, col: str, val: Any) -> "Q":
        self.flt[col] = val
        return self

    def insert(self, row: Any) -> "Q":
        self.op, self.arg = "insert", row
        return self

    def delete(self) -> "Q":
        self.op = "delete"
        return self

    async def execute(self) -> Any:
        def res(data: Any) -> Any:
            return type("R", (), {"data": data})()

        if self.op == "insert":
            self.db.dnc.append(self.arg)
            return res([])
        if self.op == "delete":
            if self.name == "do_not_contact":
                self.db.retention.append(dict(self.flt))
                return res([])
            if self.db.fail_delete:
                raise RuntimeError("boom")
            bid = self.flt["id"]
            biz = next(b for b in self.db.businesses if b["id"] == bid)
            if biz["status"] not in self.flt["in_status"]:
                return res([])
            self.db.deleted.append(bid)
            return res([{"id": bid}])
        if self.name == "businesses":
            data = [dict(b) for b in self.db.businesses if "in_id" not in self.flt or b["id"] in self.flt["in_id"]]
            if self.db.after_first_read:
                self.db.after_first_read()
                self.db.after_first_read = None
            return res(data)
        if self.name == "messages":
            return res(list(self.db.messages))
        if self.name == "status_history":
            return res(list(self.db.history))
        if self.name == "do_not_contact":
            return res([{"siren": "999999999", "phone": None, "reason": "OPT_OUT"}])
        return res([])


class Bucket:
    def __init__(self, db: "Db") -> None: self.db = db
    async def list(self, path: str, options: Any = None) -> list[dict[str, str]]:
        return [{"name": "a.webp"}] if (options or {}).get("offset", 0) == 0 else []
    async def remove(self, paths: list[str]) -> None: self.db.removed += paths


class Storage:
    def __init__(self, db: "Db") -> None: self.db = db
    def from_(self, _: str) -> Bucket: return Bucket(self.db)


class Db:
    def __init__(self) -> None:
        old = "2025-01-01T00:00:00+00:00"
        self.businesses: list[dict[str, Any]] = [
            {"id": "b1", "slug": "stop", "name": "Stop", "status": "SCRAPED", "phone": "+33611111111",
             "siret": "11122233300011", "created_at": old, "status_changed_at": old},
            {"id": "b2", "slug": "vierge", "name": "Vierge", "status": "GENERATED", "phone": "+33622222222",
             "siret": "22233344400011", "created_at": old, "status_changed_at": old},
        ]
        self.messages: list[dict[str, Any]] = [
            {"business_id": "b1", "direction": "INBOUND", "content": "STOP", "created_at": "2025-02-01T00:00:00+00:00"}]
        self.history: list[dict[str, Any]] = []
        self.dnc: list[Any] = []
        self.deleted: list[Any] = []
        self.removed: list[str] = []
        self.retention: list[Any] = []
        self.fail_delete = False
        self.after_first_read: Any = None
        self.storage = Storage(self)

    def table(self, name: str) -> Q: return Q(self, name)


async def test_dry_run_changes_nothing() -> None:
    db = Db()
    targets = await pp.purge(db, NOW, apply=False)  # type: ignore[arg-type]
    assert [t["slug"] for t in targets] == ["stop", "vierge"]
    assert db.dnc == [] and db.deleted == [] and db.removed == []
    assert await pp.count_purgeable(db, NOW) == 2  # type: ignore[arg-type]


async def test_apply_keeps_opt_out_with_normalized_phone_then_deletes() -> None:
    db = Db()
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.dnc == [{"siren": "111222333", "reason": "OPT_OUT"}, {"phone": "611111111", "reason": "OPT_OUT"}]
    assert db.deleted == ["b1", "b2"]
    assert db.removed == ["b1/a.webp", "b2/a.webp"]
    assert db.retention and db.retention[0]["reason"] == "CONTACTED"  # rétention 3 ans des CONTACTED


async def test_ex_client_discarded_not_deleted() -> None:
    db = Db()
    db.history = [{"business_id": "b2", "to_status": "ACTIVE"}]
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert [t["slug"] for t in targets] == ["stop"] and db.deleted == ["b1"]


async def test_unpaid_trial_is_purged_and_kept_as_contacted() -> None:
    # Étape 63 : un essai jamais payé (TRIAL puis DISCARDED) est purgé comme un prospect, inscrit CONTACTED.
    db = Db()
    db.history = [{"business_id": "b2", "to_status": "TRIAL"}]
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert "b2" in db.deleted
    assert next(t for t in targets if t["id"] == "b2")["dnc_reason"] == "CONTACTED"


async def test_churned_history_still_protects() -> None:
    db = Db()
    db.history = [{"business_id": "b2", "to_status": "TRIAL"}, {"business_id": "b2", "to_status": "CHURNED"}]
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert "b2" not in db.deleted


def test_unpaid_trial_without_journal_is_contacted() -> None:
    [r] = pp.select_purgeable([row("DISCARDED", was_trial=True)], NOW)
    assert r["dnc_reason"] == "CONTACTED"
    [never] = pp.select_purgeable([row("DISCARDED")], NOW)
    assert never["dnc_reason"] is None


async def test_stop_arriving_during_purge_is_recorded() -> None:
    db = Db()
    db.messages = []  # au moment de la sélection : rien

    def late_stop() -> None:
        db.messages = [{"business_id": "b1", "direction": "INBOUND", "content": "stop svp",
                        "created_at": "2025-03-01T00:00:00+00:00"}]

    # la 1re lecture de businesses est la sélection ; le STOP arrive juste après
    db.after_first_read = late_stop
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert {"siren": "111222333", "reason": "OPT_OUT"} in db.dnc and "b1" in db.deleted


async def test_trial_during_purge_not_deleted() -> None:
    db = Db()

    def to_trial() -> None:
        db.businesses[0]["status"] = "TRIAL"

    db.after_first_read = to_trial
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert "b1" not in db.deleted and "b1/a.webp" not in db.removed
    assert next(t for t in targets if t["id"] == "b1")["error"]
    assert "b2" in db.deleted


async def test_delete_failure_continues_and_keeps_media() -> None:
    db = Db()
    db.fail_delete = True
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.deleted == [] and db.removed == [] and all(t["error"] for t in targets)


def test_past_due_is_a_client_status_never_purgeable() -> None:
    assert "PAST_DUE" in pp.CLIENT_STATUSES and "PAST_DUE" not in pp.PURGEABLE_STATUSES


async def test_contacted_writes_establishment_columns_without_siren() -> None:
    db = Db()
    db.messages = [{"business_id": "b1", "direction": "OUTBOUND", "content": "Bonjour",
                    "created_at": "2025-02-01T00:00:00+00:00"}]
    db.businesses[0]["place_id"] = "PLACE1"
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.dnc == [{"siret": "11122233300011", "reason": "CONTACTED"},
                      {"place_id": "PLACE1", "reason": "CONTACTED"},
                      {"phone": "611111111", "reason": "CONTACTED"}]
    assert not any("siren" in e for e in db.dnc)


async def test_opt_out_writes_siren_phone_and_place_id() -> None:
    db = Db()
    db.businesses[0]["place_id"] = "PLACE1"
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.dnc == [{"siren": "111222333", "reason": "OPT_OUT"}, {"phone": "611111111", "reason": "OPT_OUT"},
                      {"place_id": "PLACE1", "reason": "OPT_OUT"}]


async def test_apply_fails_cleanly_when_migration_010_missing() -> None:
    db = Db()
    original = Q.execute

    async def execute(self: Q) -> Any:
        if self.name == "do_not_contact" and self.op == "select":
            raise RuntimeError("column do_not_contact.siret does not exist (42703)")
        return await original(self)

    Q.execute = execute  # type: ignore[method-assign]
    try:
        with pytest.raises(pp.PurgeError, match="010"):
            await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
        assert db.deleted == [] and db.dnc == []
        assert len(await pp.purge(db, NOW, apply=False)) == 2  # type: ignore[arg-type]  # simulation OK
    finally:
        Q.execute = original  # type: ignore[method-assign]


@pytest.mark.parametrize("kind", ["OPT_OUT", "CONTACTED"])
async def test_prospect_without_usable_key_is_not_deleted(kind: str) -> None:
    db = Db()
    db.businesses = [{"id": "b1", "slug": "sans-cle", "name": "SansClé", "status": "SCRAPED", "phone": None,
                      "siret": None, "created_at": "2025-01-01T00:00:00+00:00",
                      "status_changed_at": "2025-01-01T00:00:00+00:00"}]
    db.messages = [{"business_id": "b1", "direction": "INBOUND" if kind == "OPT_OUT" else "OUTBOUND",
                    "content": "STOP" if kind == "OPT_OUT" else "Bonjour", "created_at": "2025-02-01T00:00:00+00:00"}]
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.deleted == [] and db.dnc == [] and db.removed == []
    assert "sans clé exploitable" in targets[0]["error"]
