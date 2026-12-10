"""Étape 45 : abonnements Web Push, envoi et détection des événements (aucun appel réseau réel)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from core.config import get_settings
from core.notifier import Notifier
from core.push import PushSubscriptionIn, StoredSubscription, is_allowed_push_endpoint
from integrations import webpush as wp
from integrations.webpush import PushPayload, broadcast
from main import create_app
from scripts.generate_vapid_keys import generate_vapid_keys
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore

GOOD = "https://web.push.apple.com/abc123"
KEYS = {"p256dh": "BPk_-abc", "auth": "xyz_-12"}


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    pub, priv = generate_vapid_keys()
    monkeypatch.setenv("VITRO_VAPID_PUBLIC_KEY", pub)
    monkeypatch.setenv("VITRO_VAPID_PRIVATE_KEY", priv)
    monkeypatch.setenv("VITRO_VAPID_SUBJECT", "mailto:test@example.invalid")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


class FakeStore:
    def __init__(self, subs: list[StoredSubscription] | None = None) -> None:
        self.subs: dict[str, StoredSubscription] = {s.endpoint: s for s in subs or []}
        self.touched: list[str] = []

    async def upsert(self, sub: PushSubscriptionIn) -> bool:
        created = sub.endpoint not in self.subs
        self.subs[sub.endpoint] = StoredSubscription(endpoint=sub.endpoint, p256dh=sub.keys.p256dh, auth=sub.keys.auth)
        return created

    async def delete(self, endpoint: str) -> None:
        self.subs.pop(endpoint, None)

    async def list_all(self) -> list[StoredSubscription]:
        return list(self.subs.values())

    async def touch_success(self, endpoint: str) -> None:
        self.touched.append(endpoint)


def stored(endpoint: str = GOOD) -> StoredSubscription:
    return StoredSubscription(endpoint=endpoint, p256dh=KEYS["p256dh"], auth=KEYS["auth"])


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://web.push.apple.com/x",
        "https://fcm.googleapis.com/fcm/send/abc",
        "https://updates.push.services.mozilla.com/wpush/v2/x",
        "https://db5p.notify.windows.com/?token=1",
    ],
)
def test_allowed_hosts(endpoint: str) -> None:
    assert is_allowed_push_endpoint(endpoint)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://web.push.apple.com/x",
        "https://127.0.0.1/x",
        "https://localhost/x",
        "https://169.254.169.254/latest",
        "https://evil.com/web.push.apple.com",
        "https://web.push.apple.com.evil.com/x",
        "https://user@web.push.apple.com/x",
        "https://web.push.apple.com:8443/x",
        "https://push.services.mozilla.com/x",
        "https://evil-notify.windows.com.attacker.io/x",
        "ftp://web.push.apple.com/x",
        "https://web.push.apple.com/" + "a" * 1000,
    ],
)
def test_refused_hosts(endpoint: str) -> None:
    assert not is_allowed_push_endpoint(endpoint)


def test_subscription_model_strict() -> None:
    ok = PushSubscriptionIn.model_validate({"endpoint": GOOD, "keys": KEYS, "label": "iPhone"})
    assert ok.label == "iPhone"
    for bad in (
        {"endpoint": GOOD, "keys": KEYS, "extra": 1},
        {"endpoint": GOOD, "keys": {**KEYS, "auth": "bad key!"}},
        {"endpoint": GOOD, "keys": KEYS, "label": "x" * 81},
        {"endpoint": "https://127.0.0.1/x", "keys": KEYS},
    ):
        with pytest.raises(ValidationError):
            PushSubscriptionIn.model_validate(bad)


def test_payload_relative_url_and_size() -> None:
    for url in ("https://evil.com", "//evil.com", "commerces/1"):
        with pytest.raises(ValidationError):
            PushPayload(title="t", body="b", url=url)
    assert PushPayload(title="t", body="b", url="/commerces/1#devis").to_json().startswith("{")


def test_generate_keys_roundtrip() -> None:
    from py_vapid import Vapid

    pub, priv = generate_vapid_keys()
    assert Vapid.from_string(priv) is not None
    assert len(pub) == 87  # 65 octets en base64url sans padding


async def client(store: FakeStore):  # type: ignore[no-untyped-def]
    app = create_app(store=InMemoryJobStore(), push_store=store)
    return app, httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_routes() -> None:
    store = FakeStore()
    app, c = await client(store)
    async with app.router.lifespan_context(app), c:
        assert (await c.get("/push/public-key")).status_code == 401
        r = await c.get("/push/public-key", headers=AUTH_HEADERS)
        assert r.json()["publicKey"] == get_settings().vapid_public_key
        body = {"endpoint": GOOD, "keys": KEYS, "label": "iPhone"}
        assert (await c.post("/push/subscriptions", json=body, headers=AUTH_HEADERS)).status_code == 201
        assert (await c.post("/push/subscriptions", json=body, headers=AUTH_HEADERS)).status_code == 200
        bad = {**body, "endpoint": "https://127.0.0.1/x"}
        assert (await c.post("/push/subscriptions", json=bad, headers=AUTH_HEADERS)).status_code == 422
        r = await c.request("DELETE", "/push/subscriptions", json={"endpoint": GOOD}, headers=AUTH_HEADERS)
        assert r.json() == {"ok": True} and not store.subs


async def test_public_key_null_when_unconfigured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_VAPID_SUBJECT", "")  # vide : indépendant du .env local
    get_settings.cache_clear()
    app, c = await client(FakeStore())
    async with app.router.lifespan_context(app), c:
        assert (await c.get("/push/public-key", headers=AUTH_HEADERS)).json() == {"publicKey": None}
        assert (await c.post("/push/test", headers=AUTH_HEADERS)).status_code == 503


async def test_send_and_gone_removed(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []
    gone = "https://fcm.googleapis.com/fcm/send/dead"

    def fake_webpush(**kw: Any) -> None:
        calls.append(kw)
        if kw["subscription_info"]["endpoint"] == gone:

            class R:
                status_code = 410

            raise wp.WebPushException("gone", response=R())

    monkeypatch.setattr(wp, "webpush", fake_webpush)
    store = FakeStore([stored(), stored(gone)])
    app, c = await client(store)
    async with app.router.lifespan_context(app), c:
        r = await c.post("/push/test", headers=AUTH_HEADERS)
    assert r.json() == {"sent": 1, "removed": 1}
    assert gone not in store.subs and store.touched == [GOOD]
    assert calls[0]["ttl"] == wp.PUSH_TTL_SECONDS and calls[0]["headers"] == {"Urgency": "normal"}
    assert calls[0]["timeout"] == wp.PUSH_TIMEOUT_SECONDS and len(calls[0]["data"].encode()) <= 1024


async def test_other_errors_keep_subscription(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(**kw: Any) -> None:
        raise RuntimeError("réseau")

    monkeypatch.setattr(wp, "webpush", boom)
    store = FakeStore([stored()])
    assert await broadcast(store, PushPayload(title="t", body="b", url="/")) == (0, 0)
    assert GOOD in store.subs


# --- Notifier -------------------------------------------------------------------------------------


class FakeQuery:
    def __init__(self, rows: list[dict[str, Any]], key: str | None = None) -> None:
        self.rows, self.key, self.filters = rows, key, []

    def select(self, *_: Any) -> FakeQuery:
        return self

    def eq(self, col: str, val: Any) -> FakeQuery:
        self.rows = [r for r in self.rows if r.get(col) == val]
        return self

    def gt(self, col: str, val: str) -> FakeQuery:
        self.rows = [r for r in self.rows if r[col] > val]
        return self

    def lte(self, col: str, val: str) -> FakeQuery:
        self.rows = [r for r in self.rows if r[col] <= val]
        return self

    def in_(self, col: str, vals: list[str]) -> FakeQuery:
        self.rows = [r for r in self.rows if r[col] in vals]
        return self

    def order(self, *_: Any) -> FakeQuery:
        return self

    def range(self, a: int, b: int) -> FakeQuery:
        self.rows = self.rows[a : b + 1]
        return self

    async def execute(self) -> Any:
        class R:
            data = list(self.rows)

        return R()


class FakeDb:
    def __init__(self) -> None:
        self.visits: list[dict[str, Any]] = []
        self.quotes: list[dict[str, Any]] = []
        self.crm_events: list[dict[str, Any]] = []
        self.businesses = [
            {"id": "b1", "name": "Boulangerie Martin", "status": "READY_TO_SEND"},
            {"id": "b2", "name": "Client Actif", "status": "ACTIVE"},
        ]

    def table(self, name: str) -> FakeQuery:
        return FakeQuery({"site_visits": self.visits, "quote_requests": self.quotes, "businesses": self.businesses, "crm_events": self.crm_events}[name])


def make_notifier(db: FakeDb) -> tuple[Notifier, list[PushPayload]]:
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    return Notifier(db, FakeStore([stored()]), sender), sent


async def test_notifier_no_burst_and_once_per_day() -> None:
    db = FakeDb()
    old = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    db.visits.append({"business_id": "b1", "visits": 5, "last_at": old, "day": "2020-01-01"})
    n, sent = make_notifier(db)
    assert await n.poll_once() == 0  # visite antérieure au démarrage : aucune rafale

    t1 = n.cursor + timedelta(seconds=30)
    today = n._day.isoformat()
    db.visits.append({"business_id": "b1", "visits": 2, "last_at": t1.isoformat(), "day": today})
    db.visits.append({"business_id": "b2", "visits": 9, "last_at": t1.isoformat(), "day": today})  # client : ignoré
    assert await n.poll_once(t1 + timedelta(seconds=1)) == 1
    assert sent[0].title == "Démo ouverte : Boulangerie Martin"
    assert sent[0].body == "2 visites aujourd'hui" and sent[0].url == "/commerces/b1"

    t2 = t1 + timedelta(seconds=60)
    db.visits[1]["last_at"] = t2.isoformat()
    assert await n.poll_once(t2 + timedelta(seconds=1)) == 0  # déjà notifié aujourd'hui

    n._day = n._day - timedelta(days=1)  # changement de jour de Paris : la mémoire est réinitialisée
    db.visits[1]["last_at"] = (t2 + timedelta(seconds=90)).isoformat()
    assert await n.poll_once(t2 + timedelta(seconds=100)) == 1


async def test_notifier_quote_without_personal_data() -> None:
    db = FakeDb()
    n, sent = make_notifier(db)
    ts = (n.cursor + timedelta(seconds=5)).isoformat()
    db.quotes.append(
        {
            "id": "q1",
            "business_id": "b2",
            "created_at": ts,
            "name": "Jean Dupont",
            "phone": "0612345678",
            "message": "Bonjour je veux un devis",
        }
    )
    assert await n.poll_once(n.cursor + timedelta(seconds=10)) == 1
    p = sent[0]
    assert p.title == "Demande de devis : Client Actif" and p.url == "/commerces/b2#devis"
    blob = p.to_json()
    assert "Dupont" not in blob and "0612" not in blob and "devis" not in p.body.lower()


async def test_notifier_no_subscription_sends_nothing() -> None:
    db = FakeDb()
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    n = Notifier(db, FakeStore(), sender)
    db.quotes.append({"id": "q", "business_id": "b1", "created_at": (n.cursor + timedelta(seconds=1)).isoformat()})
    assert await n.poll_once(n.cursor + timedelta(seconds=5)) == 0 and not sent


async def test_notifier_loop_survives_errors() -> None:
    class Bad(FakeDb):
        def table(self, name: str) -> FakeQuery:
            raise RuntimeError("base indisponible")

    n = Notifier(Bad(), FakeStore([stored()]), None)
    task = asyncio.create_task(n.run(0.01))
    await asyncio.sleep(0.1)
    assert not task.done()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_notifier_quote_notified_once_despite_overlap() -> None:
    db = FakeDb()
    n, sent = make_notifier(db)
    start = n.cursor
    db.quotes.append({"id": "q1", "business_id": "b1", "created_at": (start + timedelta(seconds=5)).isoformat()})
    # Devis créé après « now » de la passe : hors fenêtre, pris à la passe suivante (borne haute).
    db.quotes.append({"id": "q2", "business_id": "b1", "created_at": (start + timedelta(seconds=15)).isoformat()})
    assert await n.poll_once(start + timedelta(seconds=10)) == 1
    # Passe suivante : q1 est encore dans la marge de recouvrement mais n'est pas renotifié.
    assert await n.poll_once(start + timedelta(seconds=20)) == 1
    assert await n.poll_once(start + timedelta(seconds=30)) == 0
    assert len(sent) == 2


async def test_notifier_send_failure_does_not_block_others() -> None:
    db = FakeDb()
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        if not sent:
            sent.append(p)
            raise RuntimeError("panne")
        sent.append(p)

    n = Notifier(db, FakeStore([stored()]), sender)
    for i in (1, 2):
        db.quotes.append({"id": f"q{i}", "business_id": "b1", "created_at": (n.cursor + timedelta(seconds=i)).isoformat()})
    assert await n.poll_once(n.cursor + timedelta(seconds=5)) == 1
    assert len(sent) == 2


def _opt_out(eid: str, bid: str, at: datetime, by: str = "opt_out_page") -> dict[str, Any]:
    return {"id": eid, "business_id": bid, "created_at": at.isoformat(), "created_by": by, "content": "STOP (page démo) 0612345678"}


async def test_notifier_opt_out_detected_without_personal_data() -> None:
    db = FakeDb()
    n, sent = make_notifier(db)
    start = n.cursor
    db.crm_events.append(_opt_out("e1", "b1", start + timedelta(seconds=5)))
    db.crm_events.append(_opt_out("e2", "b2", start + timedelta(seconds=5), by="founder"))  # autre origine : ignoré
    assert await n.poll_once(start + timedelta(seconds=10)) == 1
    p = sent[0]
    assert p.title == "Opposition reçue" and p.url == "/commerces/b1"
    assert p.body == "Boulangerie Martin ne veut plus être contacté. Démo retirée."
    assert "0612" not in p.to_json()


async def test_notifier_opt_out_once_despite_overlap() -> None:
    db = FakeDb()
    n, sent = make_notifier(db)
    start = n.cursor
    db.crm_events.append(_opt_out("e1", "b1", start + timedelta(seconds=5)))
    assert await n.poll_once(start + timedelta(seconds=10)) == 1
    assert await n.poll_once(start + timedelta(seconds=20)) == 0  # encore dans la marge de recouvrement
    db.crm_events.append(_opt_out("e2", "b1", start + timedelta(seconds=25)))
    assert await n.poll_once(start + timedelta(seconds=30)) == 1
    assert len(sent) == 2


async def test_notifier_opt_out_unknown_business() -> None:
    db = FakeDb()
    n, sent = make_notifier(db)
    db.crm_events.append(_opt_out("e1", "inconnu", n.cursor + timedelta(seconds=5)))
    assert await n.poll_once(n.cursor + timedelta(seconds=10)) == 1
    assert sent[0].body == "Un commerce ne veut plus être contacté. Démo retirée."


async def test_notifier_opt_out_send_failure_isolated() -> None:
    db = FakeDb()
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)
        if len(sent) == 1:
            raise RuntimeError("panne")

    n = Notifier(db, FakeStore([stored()]), sender)
    for i in (1, 2):
        db.crm_events.append(_opt_out(f"e{i}", "b1", n.cursor + timedelta(seconds=i)))
    assert await n.poll_once(n.cursor + timedelta(seconds=5)) == 1
    assert len(sent) == 2


async def test_notifier_opt_out_query_failure_does_not_break_others() -> None:
    class NoCrm(FakeDb):
        def table(self, name: str) -> FakeQuery:
            if name == "crm_events":
                raise RuntimeError("table absente")
            return super().table(name)

    db = NoCrm()
    n, sent = make_notifier(db)
    db.quotes.append({"id": "q1", "business_id": "b1", "created_at": (n.cursor + timedelta(seconds=1)).isoformat()})
    assert await n.poll_once(n.cursor + timedelta(seconds=5)) == 1
    assert sent[0].title.startswith("Demande de devis")


def test_push_disabled_with_invalid_subject(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_VAPID_SUBJECT", "fondateur@example.invalid")  # sans « mailto: »
    get_settings.cache_clear()
    assert not get_settings().push_enabled


def test_push_disabled_with_truncated_public_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_VAPID_PUBLIC_KEY", "abc$def")  # copier-coller abîmé
    get_settings.cache_clear()
    assert not get_settings().push_enabled
