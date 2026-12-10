"""Purge planifiée : --summary sans donnée personnelle, garde-fou massif, échec fermé, config sans clé Gemini."""

from __future__ import annotations

import logging
import os
from typing import Any

import pytest

from scripts import purge_prospects as pp
from tests.test_purge import NOW, Db, Q

SECRETS = ["Zorglub", "zorglub-pain", "Quenelle", "quenelle-bio", "611111111", "611111112", "111222333",
           "11122233300011", "PLACEX"]


class QuoteQ(Q):
    """Q + table quote_requests : lignes anciennes lues, suppressions enregistrées ; échecs injectables."""

    async def execute(self) -> Any:
        db: PDb = self.db  # type: ignore[assignment]
        if self.name == "quote_requests":
            if self.op == "delete":
                db.quotes_deleted += list(self.flt["in_id"])
                return type("R", (), {"data": []})()
            return type("R", (), {"data": [{"id": q} for q in db.quotes]})()
        if self.name == "do_not_contact" and self.op == "insert" and db.fail_dnc:
            raise RuntimeError("insert failed for phone 611111111 Zorglub")
        if self.op == "delete" and self.name == "businesses" and db.fail_delete:
            raise RuntimeError("boom for 0611111111 zorglub-pain")
        return await Q.execute(self)


class PDb(Db):
    def __init__(self, extra: int = 0) -> None:
        super().__init__()
        self.businesses[0].update(name="Zorglub", slug="zorglub-pain", phone="+33611111111", place_id="PLACEX")
        self.businesses[1].update(name="Quenelle", slug="quenelle-bio", phone="+33611111112")
        old = "2025-01-01T00:00:00+00:00"
        # commerces récents, non purgeables : alimentent le total pour la part
        for i in range(extra):
            self.businesses.append({"id": f"n{i}", "slug": f"n{i}", "name": f"N{i}", "status": "ACTIVE", "phone": None,
                                    "siret": None, "created_at": old, "status_changed_at": old})
        self.quotes = ["q1", "q2", "q3"]
        self.quotes_deleted: list[str] = []
        self.fail_dnc = False

    def table(self, name: str) -> Q:
        return QuoteQ(self, name)


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> PDb:
    fake = PDb(extra=20)

    async def get() -> PDb:
        return fake

    monkeypatch.setattr(pp, "get_supabase", get)
    return fake


def run(*args: str) -> int:
    try:
        pp.main(list(args))
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 1
    return 0


def test_summary_has_only_numbers_and_no_personal_data(db: PDb, capsys: pytest.CaptureFixture[str],
                                                       caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    assert run("--apply", "--summary") == 0
    out = capsys.readouterr()
    text = out.out + out.err + caplog.text
    for secret in SECRETS:
        assert secret not in text
    assert "prospects SUPPRIMÉS : 2" in out.out
    assert "(OPT_OUT) conservée dans do_not_contact : 1" in out.out
    assert "demandes de devis de plus de 12 mois SUPPRIMÉS : 3" in out.out
    assert db.quotes_deleted == ["q1", "q2", "q3"]


def test_summary_failure_logs_leak_nothing(db: PDb, capsys: pytest.CaptureFixture[str],
                                           caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    db.fail_delete = True
    assert run("--apply", "--summary") == 1
    out = capsys.readouterr()
    text = out.out + out.err + caplog.text
    for secret in SECRETS + ["boom"]:
        assert secret not in text
    assert "en échec : 2" in out.out


def test_simulation_summary_counts_without_deleting(db: PDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run("--summary") == 0
    out = capsys.readouterr().out
    assert "simulation" in out and ": 2" in out
    assert db.deleted == [] and db.dnc == [] and db.quotes_deleted == []
    assert not any(s in out for s in SECRETS)


def test_default_output_still_lists_names(db: PDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run() == 0
    assert "Zorglub" in capsys.readouterr().out


def test_guard_helper() -> None:
    assert pp.guard_breach(5, 100, 50, 0.25) is None
    assert "plafond de 50" in (pp.guard_breach(51, 1000, 50, 0.25) or "")
    assert "25%" in (pp.guard_breach(30, 100, 50, 0.25) or "")
    assert pp.guard_breach(25, 100, 50, 0.25) is None  # exactement à la limite : accepté


def test_guard_absolute_limit_blocks_apply(db: PDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run("--apply", "--summary", "--max-purge", "1", "--max-share", "1") == 3
    out = capsys.readouterr().out
    assert "2 prospect(s) à purger > plafond de 1" in out
    assert db.deleted == [] and db.dnc == [] and db.removed == [] and db.quotes_deleted == []


def test_guard_share_blocks_apply(db: PDb) -> None:
    # 2 à purger sur 22 commerces = 9 % : part fixée à 5 %
    assert run("--apply", "--max-share", "0.05") == 3
    assert db.deleted == [] and db.dnc == [] and db.quotes_deleted == []


def test_guard_ok_below_limits(db: PDb) -> None:
    assert run("--apply") == 0  # 2 <= 50 et 2/22 <= 25 %
    assert db.deleted == ["b1", "b2"]


def test_guard_force_lifts_it(db: PDb) -> None:
    assert run("--apply", "--max-purge", "0", "--force") == 0
    assert db.deleted == ["b1", "b2"] and db.quotes_deleted == ["q1", "q2", "q3"]


def test_guard_simulation_warns_exit_0(db: PDb, capsys: pytest.CaptureFixture[str]) -> None:
    assert run("--max-purge", "1") == 0
    assert "AVERTISSEMENT" in capsys.readouterr().out
    assert db.deleted == []


async def test_dnc_write_failure_keeps_prospect_and_exits_nonzero(db: PDb) -> None:
    db.fail_dnc = True
    targets = await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    assert db.deleted == ["b2"] and "b1/a.webp" not in db.removed  # b2 sans opposition : purgé ; b1 (STOP) conservé
    assert [t["id"] for t in targets if t.get("failed")] == ["b1"]


def test_dnc_write_failure_main_exit_code(db: PDb) -> None:
    db.fail_dnc = True
    assert run("--apply", "--summary") == 1
    assert "b1" not in db.deleted and "b1/a.webp" not in db.removed


def test_missing_gemini_key_and_env_file_is_tolerated(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VITRO_GEMINI_API_KEY", raising=False)
    from core.config import Settings, get_settings

    get_settings.cache_clear()
    try:
        with pytest.raises(Exception):  # sans la valeur fictive, Settings refuse
            Settings(_env_file=None)  # type: ignore[call-arg]
        pp.ensure_settings_env()
        assert os.environ["VITRO_GEMINI_API_KEY"] == "unused-by-purge"
        Settings(_env_file="/nonexistent/.env")  # type: ignore[call-arg]  # fichier .env absent : toléré
    finally:
        monkeypatch.setenv("VITRO_GEMINI_API_KEY", "test")
        get_settings.cache_clear()
