"""Étape 69 : délais promis aux clients (échéances, quota, routes, alertes uniques). Aucun accès réseau."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest

from core.commitments import (
    LABELS,
    Commitment,
    compute_due_at,
    modifications_this_month,
    overdue_due,
    warn_due,
)
from core.commitments_repo import BusinessInfo, MemoryCommitmentsStore, MessageInfo, SupabaseCommitmentsStore
from core.config import get_settings
from core.notifier import Notifier
from integrations.webpush import PushPayload
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore
from tests.test_push import FakeDb, FakeStore, stored

PARIS = ZoneInfo("Europe/Paris")
B1 = str(uuid.uuid4())
B2 = str(uuid.uuid4())


@pytest.fixture(autouse=True)
def _secret(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def paris(y: int, m: int, d: int, h: int = 0, mi: int = 0) -> datetime:
    return datetime(y, m, d, h, mi, tzinfo=PARIS)


def due_paris(kind: str, received: datetime) -> datetime:
    return compute_due_at(kind, received).astimezone(PARIS)


# --- Échéances ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("received", "expected"),
    [
        (paris(2026, 12, 7, 15), paris(2026, 12, 9, 15)),  # lundi 15h -> mercredi 15h
        (paris(2026, 12, 4, 18), paris(2026, 12, 8, 18)),  # vendredi 18h -> mardi 18h
        (paris(2026, 12, 5, 10), paris(2026, 12, 9, 0)),  # samedi -> départ lundi 00:00 -> mercredi 00:00
        (paris(2026, 12, 6, 23, 30), paris(2026, 12, 9, 0)),  # dimanche
        (paris(2026, 3, 27, 12), paris(2026, 3, 31, 12)),  # traverse le passage à l'heure d'été : 12h locale conservée
        (paris(2026, 10, 23, 12), paris(2026, 10, 27, 12)),  # traverse le retour à l'heure d'hiver
    ],
)
def test_rights_request_two_business_days(received: datetime, expected: datetime) -> None:
    assert due_paris("RIGHTS_REQUEST", received) == expected
    assert compute_due_at("RIGHTS_REQUEST", received).tzinfo == UTC


def test_rights_request_accepts_utc_input_and_uses_paris_local_day() -> None:
    received = datetime(2026, 12, 4, 23, 30, tzinfo=UTC)  # samedi 00:30 à Paris -> départ lundi 00:00
    assert due_paris("RIGHTS_REQUEST", received) == paris(2026, 12, 9, 0)


@pytest.mark.parametrize(("kind", "hours"), [("MODIFICATION", 72), ("CONTENT_REMOVAL", 48), ("DATA_BREACH", 48)])
def test_hours_are_absolute_across_dst(kind: str, hours: int) -> None:
    for received in (paris(2026, 3, 27, 12), paris(2026, 10, 24, 12), paris(2026, 12, 5, 10)):
        assert compute_due_at(kind, received) - received.astimezone(UTC) == timedelta(hours=hours)


def test_naive_datetime_rejected_and_unknown_kind() -> None:
    with pytest.raises(ValueError):
        compute_due_at("MODIFICATION", datetime(2026, 12, 1, 10))
    with pytest.raises(ValueError):
        compute_due_at("AUTRE", paris(2026, 12, 1, 10))


def test_labels_exact() -> None:
    assert LABELS["MODIFICATION"] == "Modification de contenu — 72 h (CGV art. 2)"
    assert LABELS["CONTENT_REMOVAL"] == "Retrait de contenu litigieux — 48 h (CGV 10.2)"
    assert LABELS["RIGHTS_REQUEST"].endswith("2 jours ouvrés (annexe art. 28, point 9)")
    assert LABELS["DATA_BREACH"].endswith("48 h (annexe art. 28, point 10)")


# --- Alertes et quota --------------------------------------------------------------------------------

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


def make(kind: str = "MODIFICATION", business: str | None = B1, received: datetime = NOW, **extra: Any) -> Commitment:
    return Commitment(
        id=extra.pop("id", str(uuid.uuid4())), business_id=business, kind=kind, received_at=received,  # type: ignore[arg-type]
        due_at=extra.pop("due_at", compute_due_at(kind, received)), created_at=received, **extra,
    )


def test_warn_and_overdue_predicates() -> None:
    c = make(due_at=NOW + timedelta(hours=30))
    assert not warn_due(c, NOW) and not overdue_due(c, NOW)
    assert warn_due(c, NOW + timedelta(hours=6))  # exactement 24 h avant
    assert not warn_due(c, NOW + timedelta(hours=30))  # à l'échéance : plus d'avertissement
    assert overdue_due(c, NOW + timedelta(hours=30))
    assert not warn_due(c.model_copy(update={"warned_at": NOW}), NOW + timedelta(hours=7))
    assert not overdue_due(c.model_copy(update={"overdue_notified_at": NOW}), NOW + timedelta(hours=31))
    done = c.model_copy(update={"done_at": NOW})
    assert not warn_due(done, NOW + timedelta(hours=7)) and not overdue_due(done, NOW + timedelta(hours=31))


def test_modifications_this_month_paris_bounds() -> None:
    now = paris(2026, 12, 15, 12)
    rows = [
        make(received=paris(2026, 11, 30, 23, 59)),  # novembre
        make(received=paris(2026, 12, 1, 0, 0)),  # borne basse incluse (30/11 23:00 UTC)
        make(received=paris(2026, 12, 31, 23, 59)),
        make(received=paris(2027, 1, 1, 0, 0)),  # janvier
        make("CONTENT_REMOVAL", received=paris(2026, 12, 10)),  # autre type
        make(business=B2, received=paris(2026, 12, 10)),  # autre commerce
        make(received=paris(2026, 12, 10), done_at=paris(2026, 12, 11)),  # faite : compte quand même
    ]
    assert modifications_this_month(rows, B1, now) == 3
    assert modifications_this_month(rows, B1, paris(2027, 1, 5)) == 1  # décembre -> janvier (changement d'année)


# --- Routes ------------------------------------------------------------------------------------------


def memory() -> MemoryCommitmentsStore:
    s = MemoryCommitmentsStore()
    s.businesses[B1] = BusinessInfo("Boulangerie Martin", "ESSENTIEL")
    s.businesses[B2] = BusinessInfo("Coiffeur Durand", None)
    return s


async def client_for(repo: MemoryCommitmentsStore) -> tuple[Any, httpx.AsyncClient]:
    app = create_app(store=InMemoryJobStore(), commitments_store=repo)
    return app, httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def iso(dt: datetime) -> str:
    return dt.isoformat()


async def test_auth_required() -> None:
    app, c = await client_for(memory())
    async with app.router.lifespan_context(app), c:
        assert (await c.get("/commitments")).status_code == 401
        assert (await c.post("/commitments", json={})).status_code == 401
        assert (await c.post(f"/commitments/{B1}/done")).status_code == 401
        assert (await c.delete(f"/commitments/{B1}")).status_code == 401


async def test_create_list_done_delete_flow() -> None:
    repo = memory()
    app, c = await client_for(repo)
    async with app.router.lifespan_context(app), c:
        r = await c.post("/commitments", json={"businessId": B1, "kind": "MODIFICATION", "note": "Changer les horaires"}, headers=AUTH_HEADERS)
        assert r.status_code == 201
        item = r.json()
        assert set(item) == {"id", "businessId", "businessName", "kind", "label", "receivedAt", "dueAt", "note", "messageId", "doneAt", "createdAt", "overdue"}
        assert item["businessName"] == "Boulangerie Martin" and item["label"] == LABELS["MODIFICATION"]
        assert item["doneAt"] is None and item["overdue"] is False and item["messageId"] is None
        received, due = datetime.fromisoformat(item["receivedAt"]), datetime.fromisoformat(item["dueAt"])
        assert due - received == timedelta(hours=72)

        r = await c.get("/commitments", params={"businessId": B1}, headers=AUTH_HEADERS)
        body = r.json()
        assert set(body) == {"items", "monthModifications", "plan"}
        assert [i["id"] for i in body["items"]] == [item["id"]] and body["monthModifications"] == 1 and body["plan"] == "ESSENTIEL"
        body = (await c.get("/commitments", headers=AUTH_HEADERS)).json()
        assert body["monthModifications"] is None and body["plan"] is None and len(body["items"]) == 1
        assert (await c.get("/commitments", params={"businessId": B2}, headers=AUTH_HEADERS)).json()["plan"] is None

        r = await c.post(f"/commitments/{item['id']}/done", headers=AUTH_HEADERS)
        assert r.status_code == 200 and r.json()["doneAt"] is not None and r.json()["overdue"] is False
        assert (await c.post(f"/commitments/{item['id']}/done", headers=AUTH_HEADERS)).status_code == 409
        assert (await c.delete(f"/commitments/{item['id']}", headers=AUTH_HEADERS)).status_code == 409  # fait

        r = await c.post("/commitments", json={"businessId": B1, "kind": "CONTENT_REMOVAL"}, headers=AUTH_HEADERS)
        cid = r.json()["id"]
        assert (await c.delete(f"/commitments/{cid}", headers=AUTH_HEADERS)).status_code == 204
        assert (await c.delete(f"/commitments/{cid}", headers=AUTH_HEADERS)).status_code == 404


async def test_data_breach_without_business_and_unknowns() -> None:
    app, c = await client_for(memory())
    async with app.router.lifespan_context(app), c:
        r = await c.post("/commitments", json={"businessId": None, "kind": "DATA_BREACH"}, headers=AUTH_HEADERS)
        assert r.status_code == 201 and r.json()["businessId"] is None and r.json()["businessName"] is None
        ghost = str(uuid.uuid4())
        assert (await c.post("/commitments", json={"businessId": ghost, "kind": "MODIFICATION"}, headers=AUTH_HEADERS)).status_code == 404
        assert (await c.get("/commitments", params={"businessId": ghost}, headers=AUTH_HEADERS)).status_code == 404
        assert (await c.post(f"/commitments/{ghost}/done", headers=AUTH_HEADERS)).status_code == 404
        assert (await c.delete(f"/commitments/{ghost}", headers=AUTH_HEADERS)).status_code == 404


async def test_validation_422() -> None:
    repo = memory()
    inbound, outbound, foreign = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    repo.messages[inbound] = MessageInfo(B1, "INBOUND")
    repo.messages[outbound] = MessageInfo(B1, "OUTBOUND")
    repo.messages[foreign] = MessageInfo(B2, "INBOUND")
    app, c = await client_for(repo)
    now = datetime.now(UTC)

    async def post(**body: Any) -> httpx.Response:
        base: dict[str, Any] = {"businessId": B1, "kind": "MODIFICATION"}
        return await c.post("/commitments", json={**base, **body}, headers=AUTH_HEADERS)

    async with app.router.lifespan_context(app), c:
        assert (await post(receivedAt=iso(now + timedelta(minutes=10)))).status_code == 422  # futur
        assert (await post(receivedAt=iso(now + timedelta(minutes=1)))).status_code == 201  # tolérance 2 min
        assert (await post(receivedAt=iso(now - timedelta(days=31)))).status_code == 422
        assert (await post(receivedAt=iso(now - timedelta(days=29)))).status_code == 201
        assert (await post(receivedAt="2026-12-01T10:00:00")).status_code == 422  # sans fuseau
        assert (await post(receivedAt="hier")).status_code == 422
        assert (await post(businessId=None)).status_code == 422  # hors violation
        assert (await post(kind="RIGHTS_REQUEST", businessId=None)).status_code == 422
        assert (await post(kind="AUTRE")).status_code == 422
        assert (await post(note="")).status_code == 422
        assert (await post(note="x" * 501)).status_code == 422
        assert (await post(note="ligne1\nligne2")).status_code == 422
        assert (await post(extra=1)).status_code == 422
        assert (await post(businessId="pas-un-uuid")).status_code == 422
        assert (await post(messageId=foreign)).status_code == 422  # message d'un autre commerce
        assert (await post(messageId=outbound)).status_code == 422  # sortant
        assert (await post(messageId=str(uuid.uuid4()))).status_code == 422  # inconnu
        assert (await post(businessId=None, kind="DATA_BREACH", messageId=inbound)).status_code == 422
        ok = await post(messageId=inbound)
        assert ok.status_code == 201 and ok.json()["messageId"] == inbound


async def test_delete_after_24h_is_409() -> None:
    repo = memory()
    old = make(received=datetime.now(UTC) - timedelta(days=2)).model_copy(update={"created_at": datetime.now(UTC) - timedelta(hours=25)})
    repo.rows[old.id] = old
    app, c = await client_for(repo)
    async with app.router.lifespan_context(app), c:
        assert (await c.delete(f"/commitments/{old.id}", headers=AUTH_HEADERS)).status_code == 409
    assert old.id in repo.rows


async def test_list_keeps_open_and_recent_done_only_and_overdue_flag() -> None:
    repo = memory()
    now = datetime.now(UTC)
    late = make(received=now - timedelta(days=5))
    old_done = make(received=now - timedelta(days=50), done_at=now - timedelta(days=40))
    recent_done = make(received=now - timedelta(days=10), done_at=now - timedelta(days=2))
    for c in (late, old_done, recent_done):
        repo.rows[c.id] = c
    app, c = await client_for(repo)
    async with app.router.lifespan_context(app), c:
        items = (await c.get("/commitments", headers=AUTH_HEADERS)).json()["items"]
    assert {i["id"] for i in items} == {late.id, recent_done.id}
    assert next(i for i in items if i["id"] == late.id)["overdue"] is True
    assert next(i for i in items if i["id"] == recent_done.id)["overdue"] is False


async def test_monthly_quota_counts_done_and_open() -> None:
    repo = memory()
    now = datetime.now(UTC)
    for done in (None, now):
        c = make(received=now - timedelta(minutes=5), done_at=done)
        repo.rows[c.id] = c
    app, c = await client_for(repo)
    async with app.router.lifespan_context(app), c:
        body = (await c.get("/commitments", params={"businessId": B1}, headers=AUTH_HEADERS)).json()
    local = now.astimezone(PARIS)
    assert body["monthModifications"] == (2 if (now - timedelta(minutes=5)).astimezone(PARIS).month == local.month else 1)


# --- Notifier ----------------------------------------------------------------------------------------


class SpyStore(MemoryCommitmentsStore):
    def __init__(self) -> None:
        super().__init__()
        self.reads = 0

    async def list_open(self) -> list[Commitment]:
        self.reads += 1
        return await super().list_open()


def make_notifier(repo: MemoryCommitmentsStore) -> tuple[Notifier, list[PushPayload]]:
    sent: list[PushPayload] = []

    async def sender(p: PushPayload) -> None:
        sent.append(p)

    return Notifier(FakeDb(), FakeStore([stored()]), sender, commitments=repo), sent


async def test_alerts_warn_then_overdue_once_each() -> None:
    repo = SpyStore()
    repo.businesses[B1] = BusinessInfo("Boulangerie Martin", "ESSENTIEL")
    c = make(received=NOW, note="secret du client")
    repo.rows[c.id] = c
    n, sent = make_notifier(repo)
    assert await n.poll_once(NOW) == 0  # 72 h avant : rien
    assert await n.poll_once(NOW + timedelta(hours=48)) == 1  # J-24 h
    assert sent[0].title == "À traiter avant ven. 04/12 13:00"  # 12:00 UTC = 13:00 Paris
    assert sent[0].body == "Modification — Boulangerie Martin" and sent[0].url == f"/commerces/{B1}"
    assert await n.poll_once(NOW + timedelta(hours=48, minutes=6)) == 0  # deuxième passe : pas de doublon
    assert await n.poll_once(NOW + timedelta(hours=72)) == 1
    assert sent[1].title == "Délai dépassé"
    assert await n.poll_once(NOW + timedelta(hours=73)) == 0
    assert len(sent) == 2 and all("secret" not in p.body + p.title for p in sent)


async def test_alerts_marker_set_before_send_and_two_backends() -> None:
    repo = MemoryCommitmentsStore()
    c = make(received=NOW)
    repo.rows[c.id] = c
    n1, sent1 = make_notifier(repo)
    n2, sent2 = make_notifier(repo)  # même base : second backend
    now = NOW + timedelta(hours=60)
    assert await n1.poll_once(now) + await n2.poll_once(now) == 1
    assert len(sent1) + len(sent2) == 1


async def test_breach_without_business_goes_to_obligations() -> None:
    repo = MemoryCommitmentsStore()
    c = make("DATA_BREACH", business=None, received=NOW)
    repo.rows[c.id] = c
    n, sent = make_notifier(repo)
    await n.poll_once(NOW + timedelta(hours=30))
    assert sent[0].url == "/obligations" and sent[0].body == "Violation de données"


async def test_done_commitment_never_alerts() -> None:
    repo = MemoryCommitmentsStore()
    c = make(received=NOW, done_at=NOW + timedelta(hours=1))
    repo.rows[c.id] = c
    n, sent = make_notifier(repo)
    assert await n.poll_once(NOW + timedelta(hours=80)) == 0 and not sent


async def test_reads_at_most_every_5_minutes() -> None:
    repo = SpyStore()
    n, _ = make_notifier(repo)
    await n.poll_once(NOW)
    await n.poll_once(NOW + timedelta(minutes=4))
    assert repo.reads == 1
    await n.poll_once(NOW + timedelta(minutes=5))
    assert repo.reads == 2


async def test_notifier_not_blocked_when_read_fails() -> None:
    repo = MemoryCommitmentsStore()
    repo.fail_reads = True
    n, sent = make_notifier(repo)
    assert await n.poll_once(NOW) == 0 and not sent


# --- Dépôt Supabase (faux client) --------------------------------------------------------------------


class _Q:
    def __init__(self, db: _Db) -> None:
        self.db, self.filters, self.payload, self.op = db, [], None, "select"

    def update(self, payload: dict[str, Any]) -> _Q:
        self.op, self.payload = "update", payload
        return self

    def eq(self, col: str, val: Any) -> _Q:
        self.filters.append(("eq", col, val))
        return self

    def is_(self, col: str, val: str) -> _Q:
        self.filters.append(("is", col, val))
        return self

    async def execute(self) -> Any:
        self.db.calls.append((self.op, self.payload, self.filters))
        row = self.db.row
        match = all(
            (row.get(col) is None) if kind == "is" else (row.get(col) == val) for kind, col, val in self.filters
        )
        data: list[dict[str, Any]] = []
        if self.op == "update" and match and self.payload is not None:
            row.update(self.payload)
            data = [row]

        class R:
            pass

        r = R()
        r.data = data  # type: ignore[attr-defined]
        return r


class _Db:
    def __init__(self) -> None:
        self.row: dict[str, Any] = {"id": "x", "warned_at": None, "done_at": None, "overdue_notified_at": None}
        self.calls: list[Any] = []

    def table(self, name: str) -> _Q:
        assert name == "commitments"
        return _Q(self)


async def test_supabase_markers_are_conditional_updates() -> None:
    db = _Db()
    repo = SupabaseCommitmentsStore(db)
    assert await repo.try_mark_warned("x", NOW) is True
    assert await repo.try_mark_warned("x", NOW) is False  # IS NULL ne correspond plus
    assert await repo.try_mark_overdue("x", NOW) is True and await repo.try_mark_overdue("x", NOW) is False
    assert await repo.mark_done("x", NOW) is True and await repo.mark_done("x", NOW) is False
    assert ("is", "warned_at", "null") in db.calls[0][2]


async def test_breach_and_rights_request_cannot_be_deleted() -> None:
    repo = memory()
    app, c = await client_for(repo)
    async with app.router.lifespan_context(app), c:
        for payload in ({"businessId": None, "kind": "DATA_BREACH"}, {"businessId": B1, "kind": "RIGHTS_REQUEST"}):
            r = await c.post("/commitments", json=payload, headers=AUTH_HEADERS)
            assert r.status_code == 201
            cid = r.json()["id"]
            assert (await c.delete(f"/commitments/{cid}", headers=AUTH_HEADERS)).status_code == 409
            assert cid in repo.rows
