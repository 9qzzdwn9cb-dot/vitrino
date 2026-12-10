"""Envoi des demandes de devis au commerçant et purge de l'adresse (faux client, aucun appel réseau)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from core import quote_mailer as qm
from core.config import get_settings
from core.notifier import Notifier
from scripts import purge_prospects as pp

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=UTC)


class Res:
    def __init__(self, data: Any) -> None:
        self.data = data


class Q:
    def __init__(self, db: Db, name: str) -> None:
        self.db, self.name, self.op, self.arg, self.f = db, name, "select", None, []

    def select(self, *_: Any) -> Q: return self
    def order(self, *_: Any) -> Q: return self
    def range(self, *_: Any) -> Q: return self
    def in_(self, c: str, v: Any) -> Q: return self._add(c, "in", v)
    def eq(self, c: str, v: Any) -> Q: return self._add(c, "eq", v)
    def is_(self, c: str, v: Any) -> Q: return self._add(c, "is", v)
    def lt(self, c: str, v: Any) -> Q: return self._add(c, "lt", v)
    def gte(self, c: str, v: Any) -> Q: return self._add(c, "gte", v)

    def _add(self, c: str, op: str, v: Any) -> Q:
        self.f.append((c, op, v))
        return self

    def update(self, row: dict[str, Any]) -> Q:
        self.op, self.arg = "update", row
        return self

    def match(self, row: dict[str, Any]) -> bool:
        for c, op, v in self.f:
            x = row.get(c)
            if op == "eq" and x != v: return False
            if op == "in" and x not in v: return False
            if op == "is" and x is not None: return False
            if op == "lt" and not x < v: return False
            if op == "gte" and not x >= v: return False
        return True

    async def execute(self) -> Res:
        rows = self.db.tables[self.name]
        hit = [r for r in rows if self.match(r)]
        if self.op == "update":
            if self.db.lose_claim and "notify_attempts" in (self.arg or {}):
                return Res([])
            for r in hit:
                r.update(self.arg)
            return Res([{"id": r["id"]} for r in hit])
        return Res([dict(r) for r in hit])


class Db:
    def __init__(self, quotes: list[dict[str, Any]], businesses: list[dict[str, Any]]) -> None:
        self.tables = {"quote_requests": quotes, "businesses": businesses}
        self.lose_claim = False

    def table(self, name: str) -> Q: return Q(self, name)


def quote(i: str = "q1", **kw: Any) -> dict[str, Any]:
    base = {"id": i, "business_id": "b1", "created_at": (NOW - timedelta(minutes=5)).isoformat(), "name": "Alice",
            "phone": "+33 6 12 34 56 78", "email": "alice@x.test", "service": "Gâteau", "message": "Bonjour, un devis",
            "notified_at": None, "notify_attempts": 0, "status": "NEW"}
    return {**base, **kw}


def biz(email: str | None = "boulanger@y.test", status: str = "TRIAL") -> dict[str, Any]:
    return {"id": "b1", "name": "Boulangerie Dupont", "status": status, "quote_notify_email": email}


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_RESEND_API_KEY", "re_test")
    monkeypatch.setenv("VITRO_QUOTE_EMAIL_FROM", "Marque <devis@mail.example.test>")
    get_settings.cache_clear()
    qm._warned_disabled = False
    yield
    get_settings.cache_clear()


class Mail:
    def __init__(self, status: int = 200) -> None:
        self.status, self.requests = status, []

    def client(self) -> httpx.AsyncClient:
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(self.status, json={})

        return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_sends_and_marks_notified() -> None:
    db, mail = Db([quote()], [biz()]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 1
    q = db.tables["quote_requests"][0]
    assert q["notified_at"] is not None and q["notify_attempts"] == 1
    req = mail.requests[0]
    assert req.headers["Idempotency-Key"] == "quote-q1"
    body = json.loads(req.content)
    assert body["to"] == ["boulanger@y.test"] and body["reply_to"] == "alice@x.test"
    assert body["from"] == "Marque <devis@mail.example.test>"
    assert body["subject"] == "Nouvelle demande de devis via votre site"
    assert "Boulangerie Dupont" in body["text"] and "12:55" in body["text"]  # 11:55 UTC = 12:55 Paris
    assert f"Message envoyé par {get_settings().brand_name}, qui héberge votre site." in body["text"]
    assert "Répondez directement à cette personne" in body["text"]


async def test_reply_to_absent_without_visitor_email() -> None:
    db, mail = Db([quote(email=None)], [biz()]), Mail()
    await qm.notify_quotes_once(db, NOW, client=mail.client())
    assert "reply_to" not in json.loads(mail.requests[0].content)
    assert "E-mail :" not in json.loads(mail.requests[0].content)["text"]


async def test_no_address_does_nothing() -> None:
    db, mail = Db([quote()], [biz(None)]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == []
    assert db.tables["quote_requests"][0]["notify_attempts"] == 0


async def test_disabled_without_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VITRO_RESEND_API_KEY")
    get_settings.cache_clear()
    db, mail = Db([quote()], [biz()]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == [] and db.tables["quote_requests"][0]["notify_attempts"] == 0


async def test_html_is_escaped() -> None:
    db, mail = Db([quote(message="<script>alert(1)</script> & plus", name="<b>Bob</b>")], [biz()]), Mail()
    await qm.notify_quotes_once(db, NOW, client=mail.client())
    html_body = json.loads(mail.requests[0].content)["html"]
    assert "<script>" not in html_body and "&lt;script&gt;" in html_body and "&lt;b&gt;Bob" in html_body


async def test_lost_conditional_update_skips() -> None:
    db, mail = Db([quote()], [biz()]), Mail()
    db.lose_claim = True
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == []


async def test_five_attempts_stop() -> None:
    db, mail = Db([quote(notify_attempts=5)], [biz()]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == []


async def test_old_backlog_ignored() -> None:
    old = quote(created_at=(NOW - timedelta(hours=21)).isoformat())
    db, mail = Db([old], [biz()]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == []


async def test_spam_not_sent() -> None:
    db, mail = Db([quote(status="SPAM")], [biz()]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == [] and db.tables["quote_requests"][0]["notify_attempts"] == 0


@pytest.mark.parametrize("status", ["GENERATED", "CHURNED", "DISCARDED"])
async def test_business_not_live_not_sent(status: str) -> None:
    db, mail = Db([quote()], [biz(status=status)]), Mail()
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    assert mail.requests == [] and db.tables["quote_requests"][0]["notify_attempts"] == 0


async def test_footer_states_retention() -> None:
    db, mail = Db([quote()], [biz()]), Mail()
    await qm.notify_quotes_once(db, NOW, client=mail.client())
    assert "12 mois au plus" in json.loads(mail.requests[0].content)["text"]


async def test_failure_keeps_row_pending() -> None:
    db, mail = Db([quote()], [biz()]), Mail(status=400)
    assert await qm.notify_quotes_once(db, NOW, client=mail.client()) == 0
    q = db.tables["quote_requests"][0]
    assert q["notified_at"] is None and q["notify_attempts"] == 1


async def test_notifier_poll_survives_mailer_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    async def boom(*_: Any, **__: Any) -> int:
        raise RuntimeError("down")

    import core.notifier as nt
    monkeypatch.setattr(nt, "notify_quotes_once", boom)

    class Store:
        async def list_all(self) -> list[Any]: return []

    n = Notifier(Db([], []), Store())  # type: ignore[arg-type]
    assert await n.poll_once(NOW) == 0


def test_settings_flag() -> None:
    s = get_settings()
    assert s.quote_email_enabled and isinstance(s.resend_api_key, SecretStr)


# --------------------------------------------------------------------------- purge


async def test_purge_clears_notify_email() -> None:
    db = Db([], [biz()])
    await pp.clear_quote_notify_email(db, "b1", "x")  # type: ignore[arg-type]
    assert db.tables["businesses"][0]["quote_notify_email"] is None


async def test_purge_tolerates_missing_column() -> None:
    class MissingCol(Exception):
        code = "42703"

    class Broken:
        def table(self, _: str) -> Any:
            raise MissingCol("column quote_notify_email does not exist")

    await pp.clear_quote_notify_email(Broken(), "b1", "x")  # type: ignore[arg-type]
