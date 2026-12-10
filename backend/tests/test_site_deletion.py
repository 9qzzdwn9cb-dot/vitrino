"""Phase « suppression des données du site » de la purge : échéance, sélection, ordre, garde-fous, summary."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from scripts import purge_prospects as pp

PARIS = ZoneInfo("Europe/Paris")
NOW = datetime(2026, 12, 31, 12, 0, tzinfo=UTC)
NOTE_TRIAL = "Données du site supprimées (30 jours après la fin de l'essai)"
NOTE_CHURNED = "Données du site supprimées (30 jours après la fin du contrat)"


# --------------------------------------------------------------------------- échéance


def test_constants() -> None:
    assert pp.TRIAL_SITE_DELETION_DAY == 38 and pp.CHURNED_SITE_DELETION_DAY == 30


def test_trial_due_is_paris_midnight_plus_38_days() -> None:
    due = pp.site_deletion_due("TRIAL", datetime(2026, 11, 20, 15, 30, tzinfo=UTC))
    assert due == datetime(2026, 12, 28, 0, 0, tzinfo=PARIS)
    assert due == datetime(2026, 12, 27, 23, 0, tzinfo=UTC)


def test_churned_due_is_paris_midnight_plus_30_days() -> None:
    due = pp.site_deletion_due("CHURNED", datetime(2026, 11, 20, 15, 30, tzinfo=UTC))
    assert due == datetime(2026, 12, 20, 0, 0, tzinfo=PARIS)


def test_late_evening_utc_is_next_day_in_paris() -> None:
    # 20/11 23:30 UTC = 21/11 00:30 à Paris : le jour compté est le 21
    due = pp.site_deletion_due("CHURNED", datetime(2026, 11, 20, 23, 30, tzinfo=UTC))
    assert due == datetime(2026, 12, 21, 0, 0, tzinfo=PARIS)


def test_dst_spring_forward_uses_local_midnight() -> None:
    # 20/02/2027 + 30 j = 22/03/2027 (heure d'hiver, UTC+1) ; +38 j depuis le 20/02 = 30/03 (heure d'été, UTC+2)
    winter = pp.site_deletion_due("CHURNED", datetime(2027, 2, 20, 10, 0, tzinfo=UTC))
    assert winter is not None and winter.astimezone(UTC) == datetime(2027, 3, 21, 23, 0, tzinfo=UTC)
    summer = pp.site_deletion_due("TRIAL", datetime(2027, 2, 20, 10, 0, tzinfo=UTC))
    assert summer is not None and summer.astimezone(UTC) == datetime(2027, 3, 29, 22, 0, tzinfo=UTC)
    # +30 jours à travers le passage à l'heure d'été (28/03/2027) : minuit local, pas +720 h
    across = pp.site_deletion_due("CHURNED", datetime(2027, 3, 1, 10, 0, tzinfo=UTC))
    assert across is not None and across.astimezone(UTC) == datetime(2027, 3, 30, 22, 0, tzinfo=UTC)


def test_dst_fall_back_uses_local_midnight() -> None:
    # fin d'heure d'été le 31/10/2027 : 30 j depuis le 15/10 = 14/11 (UTC+1) ; 30 j depuis le 01/10 = 31/10 00:00 (UTC+2)
    after = pp.site_deletion_due("CHURNED", datetime(2027, 10, 15, 10, 0, tzinfo=UTC))
    assert after is not None and after.astimezone(UTC) == datetime(2027, 11, 13, 23, 0, tzinfo=UTC)
    before = pp.site_deletion_due("CHURNED", datetime(2027, 10, 1, 10, 0, tzinfo=UTC))
    assert before is not None and before.astimezone(UTC) == datetime(2027, 10, 30, 22, 0, tzinfo=UTC)


@pytest.mark.parametrize("status", ["ACTIVE", "PAST_DUE", "DISCARDED", "SCRAPED", "GENERATED", "READY_TO_SEND"])
def test_other_statuses_have_no_due(status: str) -> None:
    assert pp.site_deletion_due(status, datetime(2026, 1, 1, tzinfo=UTC)) is None


# --------------------------------------------------------------------------- faux client


class Res:
    def __init__(self, data: Any) -> None:
        self.data = data


class SQ:
    def __init__(self, db: SDb, name: str) -> None:
        self.db, self.name, self.op, self.arg, self.flt = db, name, "select", None, {}

    def select(self, *_: Any) -> SQ: return self
    def order(self, *_: Any) -> SQ: return self
    def range(self, *_: Any) -> SQ: return self
    def lt(self, *_: Any) -> SQ: return self

    def in_(self, col: str, vals: Any) -> SQ:
        self.flt[f"in_{col}"] = vals
        return self

    def eq(self, col: str, val: Any) -> SQ:
        self.flt[col] = val
        return self

    def insert(self, row: Any) -> SQ:
        self.op, self.arg = "insert", row
        return self

    def update(self, row: Any) -> SQ:
        self.op, self.arg = "update", row
        return self

    def delete(self) -> SQ:
        self.op = "delete"
        return self

    async def execute(self) -> Res:
        db = self.db
        db.log.append((self.op, self.name))
        if self.name in db.fail_tables and self.op == "delete":
            raise db.fail_tables[self.name]
        if self.name == "crm_events" and self.op == "select":
            return Res([{"id": f"n{i}", "business_id": n["business_id"]} for i, n in enumerate(db.notes)
                        if n["content"] == self.flt.get("content") and n["kind"] == self.flt.get("kind")
                        and n["business_id"] in self.flt.get("in_business_id", [])])
        if self.name == "crm_events" and self.op == "insert":
            if db.fail_note:
                raise RuntimeError("note failed Boulangerie Dupont")
            db.notes.append(self.arg)
            return Res([self.arg])
        if self.name == "businesses":
            if self.op == "update":
                biz = next(b for b in db.businesses if b["id"] == self.flt["id"])
                db.n_updates += 1
                if db.race_at == db.n_updates:
                    biz["status"] = "ACTIVE"
                if biz["status"] != self.flt["status"] or biz["status_changed_at"] != self.flt["status_changed_at"]:
                    return Res([])
                biz.update(self.arg)
                if "site_config" in self.arg:
                    biz["has_config"] = None
                db.updates.append((biz["id"], dict(self.arg), dict(self.flt)))
                return Res([{"id": biz["id"]}])
            rows = [dict(b) for b in db.businesses
                    if b["status"] in self.flt.get("in_status", [b["status"]])
                    and ("in_id" not in self.flt or b["id"] in self.flt["in_id"])]
            return Res(rows)
        if self.op == "delete":
            db.deleted_rows.append((self.name, self.flt.get("business_id")))
            return Res([])
        return Res([])


class SBucket:
    def __init__(self, db: SDb) -> None: self.db = db

    async def list(self, path: str, options: Any = None) -> list[dict[str, str]]:
        self.db.log.append(("list", "storage"))
        if self.db.fail_media:
            raise RuntimeError("storage down")
        return [{"name": "a.webp"}, {"name": "b.webp"}] if (options or {}).get("offset", 0) == 0 else []

    async def remove(self, paths: list[str]) -> None:
        self.db.log.append(("remove", "storage"))
        self.db.removed += paths


class SStorage:
    def __init__(self, db: SDb) -> None: self.db = db
    def from_(self, _: str) -> SBucket: return SBucket(self.db)


class SDb:
    def __init__(self, businesses: list[dict[str, Any]] | None = None) -> None:
        self.businesses = businesses if businesses is not None else []
        self.log: list[tuple[str, str]] = []
        self.deleted_rows: list[tuple[str, Any]] = []
        self.removed: list[str] = []
        self.notes: list[dict[str, Any]] = []
        self.updates: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
        self.fail_tables: dict[str, Exception] = {}
        self.fail_note = False
        self.race_at = 0  # numéro (1 = verrou, 2 = update final) de l'update avant lequel le commerce devient ACTIVE
        self.n_updates = 0
        self.fail_media = False
        self.storage = SStorage(self)

    def table(self, name: str) -> SQ: return SQ(self, name)

    def writes(self) -> list[tuple[str, str]]:
        return [e for e in self.log if e[0] in ("delete", "update", "insert", "remove")]


def biz(i: str, status: str = "TRIAL", changed: str = "2026-11-20T10:00:00+00:00", *, config: bool = True,
        domain: str | None = "boulangerie-dupont.fr", name: str = "Boulangerie Dupont") -> dict[str, Any]:
    return {"id": i, "slug": f"slug-{i}", "name": name, "status": status, "status_changed_at": changed,
            "custom_domain": domain, "has_config": {"colors": 1} if config else None}


@pytest.fixture(autouse=True)
def reval(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str | None]]:
    calls: list[tuple[str, str | None]] = []

    async def fake(slug: str, domain: str | None) -> bool:
        calls.append((slug, domain))
        return True

    import agents.copywriter as cw
    monkeypatch.setattr(cw, "revalidate_site", fake)
    return calls


# --------------------------------------------------------------------------- sélection


async def test_trial_before_at_after_due() -> None:
    db = SDb([biz("a")])  # TRIAL du 20/11 -> échéance 28/12 minuit Paris = 27/12 23:00 UTC
    before = datetime(2026, 12, 27, 22, 59, tzinfo=UTC)
    at = datetime(2026, 12, 27, 23, 0, tzinfo=UTC)
    after = datetime(2026, 12, 28, 8, 0, tzinfo=UTC)
    assert await pp.purge_sites(db, before, apply=False) == []  # type: ignore[arg-type]
    assert len(await pp.purge_sites(db, at, apply=False)) == 1  # type: ignore[arg-type]
    assert len(await pp.purge_sites(db, after, apply=False)) == 1  # type: ignore[arg-type]
    assert await pp.count_sites_due(db, before) == 0  # type: ignore[arg-type]
    assert await pp.count_sites_due(db, after) == 1  # type: ignore[arg-type]


async def test_active_and_past_due_never_selected() -> None:
    old = "2020-01-01T00:00:00+00:00"
    db = SDb([biz("a", "ACTIVE", old), biz("b", "PAST_DUE", old), biz("c", "DISCARDED", old), biz("d", "CHURNED", old)])
    targets = await pp.purge_sites(db, NOW, apply=False)  # type: ignore[arg-type]
    assert [t["id"] for t in targets] == ["d"]


async def test_trial_due_always_eligible_churned_depends_on_remains_or_note() -> None:
    old = "2026-01-01T00:00:00+00:00"
    db = SDb([
        biz("t", config=False, domain=None),                       # essai échu, rien restant : encore éligible
        biz("c1", "CHURNED", old, config=False, domain=None),      # nettoyé AVEC note : ignoré
        biz("c2", "CHURNED", old, config=False, domain=None),      # nettoyé SANS note : repris
        biz("c3", "CHURNED", old, config=False, domain="x.fr"),    # domaine restant
        biz("c4", "CHURNED", old, domain=None),                    # config restante
    ])
    db.notes.append({"business_id": "c1", "kind": "NOTE", "content": NOTE_CHURNED, "created_by": "purge_sites"})
    db.notes.append({"business_id": "c2", "kind": "NOTE", "content": NOTE_TRIAL, "created_by": "x"})  # autre note
    targets = await pp.purge_sites(db, NOW, apply=False)  # type: ignore[arg-type]
    assert sorted(t["id"] for t in targets) == ["c2", "c3", "c4", "t"]
    assert await pp.count_sites_due(db, NOW) == 4  # type: ignore[arg-type]


async def test_count_sites_due_zero_on_error() -> None:
    class Broken:
        def table(self, _: str) -> Any:
            raise RuntimeError("down")

    assert await pp.count_sites_due(Broken(), NOW) == 0  # type: ignore[arg-type]


# --------------------------------------------------------------------------- application


async def test_apply_trial_order_and_effects(reval: list[tuple[str, str | None]]) -> None:
    db = SDb([biz("a")])
    stats = pp.SiteStats()
    targets = await pp.purge_sites(db, NOW, apply=True, stats=stats)  # type: ignore[arg-type]
    assert targets[0]["deleted"] is True
    writes = db.writes()
    assert writes[0] == ("update", "businesses")  # verrou d'abord
    assert [w for w in writes if w[1] != "storage"][-2:] == [("update", "businesses"), ("insert", "crm_events")]
    last_delete = max(i for i, w in enumerate(writes) if w[0] in ("delete", "remove"))
    assert [i for i, w in enumerate(writes) if w == ("update", "businesses")][1] > last_delete
    assert sorted(t for t, _ in db.deleted_rows) == sorted(pp.SITE_TABLES)
    assert all(b == "a" for _, b in db.deleted_rows)
    assert db.removed == ["a/a.webp", "a/b.webp"] and stats.media_deleted == 2
    assert db.businesses[0]["status"] == "DISCARDED"
    assert db.businesses[0]["site_config"] is None and db.businesses[0]["custom_domain"] is None
    guard = {"id": "a", "status": "TRIAL", "status_changed_at": "2026-11-20T10:00:00+00:00"}
    assert [u[2] for u in db.updates] == [guard, guard]
    assert db.updates[0][1] == {"site_config": None}
    assert db.updates[1][1] == {"custom_domain": None, "status": "DISCARDED"}
    assert db.notes == [{"business_id": "a", "kind": "NOTE", "content": NOTE_TRIAL, "created_by": "purge_sites"}]
    assert reval == [("slug-a", "boulangerie-dupont.fr")]


async def test_churned_stays_churned_with_contract_note() -> None:
    db = SDb([biz("a", "CHURNED", "2026-11-01T10:00:00+00:00")])
    await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.businesses[0]["status"] == "CHURNED"
    assert [u[1] for u in db.updates] == [{"site_config": None}, {"custom_domain": None}]
    assert db.notes[0]["content"] == NOTE_CHURNED


async def test_missing_optional_tables_tolerated_other_failure_stops_before_update() -> None:
    db = SDb([biz("a")])
    db.fail_tables = {"quote_requests": RuntimeError('relation "quote_requests" does not exist'),
                      "site_clicks": RuntimeError("Could not find the table 'public.site_clicks'")}
    targets = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert targets[0].get("deleted") is True
    db2 = SDb([biz("a")])
    db2.fail_tables = {"site_visits": RuntimeError("permission denied")}
    targets2 = await pp.purge_sites(db2, NOW, apply=True)  # type: ignore[arg-type]
    assert targets2[0]["failed"] is True and len(db2.updates) == 1 and db2.businesses[0]["status"] == "TRIAL"
    db3 = SDb([biz("a")])
    db3.fail_tables = {"site_config_versions": RuntimeError('relation "site_config_versions" does not exist')}
    assert (await pp.purge_sites(db3, NOW, apply=True))[0]["failed"] is True  # type: ignore[arg-type]  # table obligatoire


async def test_race_before_lock_touches_nothing() -> None:
    db = SDb([biz("a")])
    db.race_at = 1  # passe en ACTIVE juste avant le verrou
    targets = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert targets[0]["failed"] is True and "statut changé" in targets[0]["error"]
    assert db.deleted_rows == [] and db.removed == [] and db.notes == []
    assert ("list", "storage") not in db.log and db.businesses[0]["has_config"] is not None


async def test_race_before_final_update_is_error_not_exception() -> None:
    db = SDb([biz("a")])
    db.race_at = 2
    targets = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert targets[0]["failed"] is True and "statut changé" in targets[0]["error"]
    assert db.notes == [] and db.businesses[0]["status"] == "ACTIVE"


@pytest.mark.parametrize("status,changed", [("TRIAL", "2026-11-20T10:00:00+00:00"),
                                            ("CHURNED", "2026-11-01T10:00:00+00:00")])
async def test_media_failure_after_lock_is_resumed_next_pass(status: str, changed: str) -> None:
    db = SDb([biz("a", status, changed, domain=None if status == "CHURNED" else "x.fr")])
    db.fail_media = True
    first = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert first[0]["failed"] is True and db.businesses[0]["has_config"] is None  # verrou posé
    assert db.businesses[0]["status"] == status and db.notes == []
    db.fail_media = False
    again = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert [t["id"] for t in again] == ["a"] and again[0]["deleted"] is True
    assert db.businesses[0]["status"] == ("DISCARDED" if status == "TRIAL" else "CHURNED") and len(db.notes) == 1
    if status == "CHURNED":
        assert await pp.count_sites_due(db, NOW) == 0  # type: ignore[arg-type]


async def test_churned_note_failure_is_real_failure_resumed_next_pass() -> None:
    db = SDb([biz("a", "CHURNED", "2026-11-01T10:00:00+00:00")])
    db.fail_note = True
    first = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert first[0]["failed"] is True and not first[0]["deleted"]
    assert await pp.count_sites_due(db, NOW) == 1  # type: ignore[arg-type]  # sans note : repris
    db.fail_note = False
    assert (await pp.purge_sites(db, NOW, apply=True))[0]["deleted"] is True  # type: ignore[arg-type]
    assert await pp.count_sites_due(db, NOW) == 0  # type: ignore[arg-type]


async def test_fresh_recheck_skips_modified_business() -> None:
    db = SDb([biz("a")])
    real = pp.load_sites
    calls = {"n": 0}

    async def flaky(client: Any, *, ids: list[str] | None = None) -> list[dict[str, Any]]:
        calls["n"] += 1
        if ids is not None:
            db.businesses[0]["status"] = "ACTIVE"
        return await real(client, ids=ids)

    pp.load_sites = flaky  # type: ignore[assignment]
    try:
        targets = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    finally:
        pp.load_sites = real  # type: ignore[assignment]
    assert "modifié depuis la sélection" in targets[0]["error"] and not targets[0].get("failed")
    assert db.writes() == []


async def test_note_failure_is_warning_only() -> None:
    db = SDb([biz("a")])
    db.fail_note = True
    targets = await pp.purge_sites(db, NOW, apply=True)  # type: ignore[arg-type]
    assert targets[0]["deleted"] is True and not targets[0].get("failed")


async def test_simulation_writes_nothing() -> None:
    db = SDb([biz("a"), biz("b", "CHURNED", "2026-01-01T00:00:00+00:00")])
    targets = await pp.purge_sites(db, NOW, apply=False)  # type: ignore[arg-type]
    assert len(targets) == 2 and db.writes() == []


async def test_site_guard_blocks_everything_before_write() -> None:
    db = SDb([biz(str(i)) for i in range(11)])
    with pytest.raises(pp.SiteGuardError):
        await pp.purge_sites(db, NOW, apply=True, max_sites=pp.DEFAULT_MAX_SITES)  # type: ignore[arg-type]
    assert db.writes() == []
    ten = SDb([biz(str(i)) for i in range(10)])
    done = await pp.purge_sites(ten, NOW, apply=True, max_sites=pp.DEFAULT_MAX_SITES)  # type: ignore[arg-type]
    assert sum(1 for t in done if t.get("deleted")) == 10


# --------------------------------------------------------------------------- CLI


@pytest.fixture
def cli(monkeypatch: pytest.MonkeyPatch) -> SDb:
    fake = SDb([biz(str(i)) for i in range(11)])

    async def get() -> SDb:
        return fake

    monkeypatch.setattr(pp, "get_supabase", get)
    monkeypatch.setattr(pp, "datetime", type("D", (datetime,), {"now": classmethod(lambda cls, tz=None: NOW)}))
    return fake


def run(*args: str) -> int:
    try:
        pp.main(list(args))
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 1
    return 0


def test_cli_guard_exit_3_nothing_written_force_passes(cli: SDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run("--apply", "--summary") == 3
    assert [w for w in cli.writes() if w[1] != "do_not_contact"] == []  # (rétention CONTACTED : autre phase)
    assert "garde-fou sites" in capsys.readouterr().out
    assert run("--apply", "--summary", "--max-sites", "11") == 0
    assert len(cli.updates) == 22 and all(b["status"] == "DISCARDED" for b in cli.businesses)


def test_cli_force_lifts_guard(cli: SDb) -> None:
    assert run("--apply", "--summary", "--force") == 0
    assert len(cli.updates) == 22


def test_cli_simulation_lists_and_writes_nothing(cli: SDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run() == 0
    out = capsys.readouterr().out
    assert "11 site(s) à supprimer" in out and "Boulangerie Dupont (slug-0, TRIAL) échéance 2026-12-28" in out
    assert cli.writes() == []


def test_cli_summary_has_numbers_only(cli: SDb, capsys: pytest.CaptureFixture[str],
                                      caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    cli.businesses[0].update(status="CHURNED", status_changed_at="2026-11-01T10:00:00+00:00")
    assert run("--apply", "--summary", "--force") == 0
    out = capsys.readouterr()
    text = out.out + out.err + caplog.text
    for secret in ("Boulangerie", "Dupont", "slug-", "boulangerie-dupont.fr"):
        assert secret not in text
    assert "sites SUPPRIMÉS : 11" in out.out
    assert "dont essais passés en DISCARDED : 10" in out.out and "dont anciens clients : 1" in out.out
    assert "fichiers site-media supprimés : 22" in out.out and "en échec : 0" in out.out


def test_cli_site_failure_exit_1_without_personal_data(cli: SDb, capsys: pytest.CaptureFixture[str],
                                                       caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    cli.fail_tables = {"site_visits": RuntimeError("denied for Boulangerie Dupont slug-3")}
    assert run("--apply", "--summary", "--force") == 1
    out = capsys.readouterr()
    text = out.out + out.err + caplog.text
    assert "Dupont" not in text and "slug-" not in text and "en échec : 11" in out.out
