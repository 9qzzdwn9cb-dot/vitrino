"""Étape 77 : lien de gestion du commerçant (jeton, routes /merchant/*, routes QG). Aucun réseau, aucune base."""

from __future__ import annotations

import base64
import logging
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest

from agents.concierge import ConciergeError
from core.config import get_settings
from core.layout import paris_today
from core.merchant_links import (
    LINK_DAYS,
    LinkStatus,
    MerchantAuthError,
    MerchantContext,
    SiteState,
    is_valid_token_format,
    new_token,
    token_hash,
)
from main import MAX_PHOTO_REQUEST_BYTES, create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore

MERCHANT_SECRET = "m" * 40
MERCHANT_HEADERS = {"Authorization": f"Bearer {MERCHANT_SECRET}"}
BID = "11111111-1111-1111-1111-111111111111"
SLUG = "boulangerie-test"


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    monkeypatch.setenv("VITRO_MERCHANT_API_SECRET", MERCHANT_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


class CountingJobStore(InMemoryJobStore):
    async def count_merchant_photos(self, slug: str, since: datetime) -> int:
        return sum(
            1 for j in self.jobs.values()
            if j.params.get("source") == "merchant" and j.params.get("slug") == slug and j.params.get("photo")
            and j.created_at >= since
        )


class FakeLinks:
    """Magasin de liens en mémoire, même logique de refus que l'implémentation Supabase."""

    def __init__(self, status: str = "TRIAL") -> None:
        self.business = {"id": BID, "slug": SLUG, "name": "Boulangerie Test", "status": status}
        self.links: list[dict[str, Any]] = []
        self.banner: dict[str, Any] | None = None
        self.banner_supported = True
        self.uploads = 0
        self.verify_calls = 0

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        return dict(self.business) if slug == self.business["slug"] else None

    async def revoke_all(self, business_id: str) -> None:
        for link in self.links:
            if link["revoked_at"] is None:
                link["revoked_at"] = datetime.now(UTC)

    async def create(self, business_id: str, created_by: str | None) -> tuple[str, datetime]:
        await self.revoke_all(business_id)
        token = new_token()
        now = datetime.now(UTC)
        self.links.append({"hash": token_hash(token), "created_at": now, "expires_at": now + timedelta(days=LINK_DAYS),
                           "revoked_at": None, "last_used_at": None})
        return token, now + timedelta(days=LINK_DAYS)

    async def status(self, business_id: str) -> LinkStatus | None:
        live = [x for x in self.links if x["revoked_at"] is None and x["expires_at"] > datetime.now(UTC)]
        if not live:
            return None
        x = live[-1]
        return LinkStatus(created_at=x["created_at"], expires_at=x["expires_at"], last_used_at=x["last_used_at"])

    async def verify(self, slug: str, token: str) -> MerchantContext:
        self.verify_calls += 1
        link = next((x for x in self.links if x["hash"] == token_hash(token)), None)
        if (link is None or link["revoked_at"] or link["expires_at"] <= datetime.now(UTC)
                or slug != self.business["slug"] or self.business["status"] not in ("TRIAL", "ACTIVE", "PAST_DUE")):
            raise MerchantAuthError()
        link["last_used_at"] = datetime.now(UTC)
        return MerchantContext(business_id=BID, slug=SLUG, name=self.business["name"], status=self.business["status"],
                               expires_at=link["expires_at"])

    async def site_state(self, business_id: str) -> SiteState:
        return SiteState(banner=self.banner, banner_supported=self.banner_supported, uploads=self.uploads)


class FakeConcierge:
    def __init__(self) -> None:
        self.banners: list[tuple[str, dict[str, Any] | None, str | None]] = []
        self.photos: list[str] = []
        self.fail_photo = False

    async def set_flash_banner(self, slug: str, banner: dict[str, Any] | None, admin: str | None) -> Any:
        self.banners.append((slug, banner, admin))

    async def prepare(self, slug: str, *, need_site: bool = True) -> Any:
        return object()

    async def add_photo(self, prepared: Any, filename: str, content_type: str, data_base64: str) -> Any:
        if self.fail_photo:
            raise ConciergeError("secret interne", 422)
        self.photos.append(filename)
        return object(), None


class Harness:
    def __init__(self, status: str = "TRIAL") -> None:
        self.links = FakeLinks(status)
        self.jobs = CountingJobStore()
        self.svc = FakeConcierge()
        self.app = create_app(store=self.jobs, chat=object(), concierge=self.svc,  # type: ignore[arg-type]
                              merchant_store=self.links, push_store=None)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")

    async def token(self) -> str:
        async with self.client() as c:
            r = await c.post(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)
        assert r.status_code == 201
        return re.search(r"token=([\w-]+)", r.json()["url"]).group(1)  # type: ignore[union-attr]


# Le contrat JSON de PhotoUpload est en snake_case côté QG existant ; la route marchand utilise le même modèle.
def photo_json(name: str = "a.jpg") -> dict[str, str]:
    return {"filename": name, "content_type": "image/jpeg", "data_base64": base64.b64encode(b"x" * 20).decode()}


def end_date(days: int = 5) -> str:
    return (paris_today() + timedelta(days=days)).isoformat()


async def call(h: Harness, method: str, path: str, *, token: str | None, json: Any = None,
               headers: dict[str, str] | None = None, content: bytes | None = None) -> httpx.Response:
    hdrs = dict(headers if headers is not None else MERCHANT_HEADERS)
    if token is not None:
        hdrs["X-Merchant-Token"] = token
    async with h.app.router.lifespan_context(h.app):
        async with h.client() as c:
            return await c.request(method, path, headers=hdrs, json=json, content=content)


# ---------------------------------------------------------------- jeton


def test_token_format_and_hash() -> None:
    t = new_token()
    assert is_valid_token_format(t) and len(token_hash(t)) == 64
    for bad in ("", "a" * 31, "a" * 65, "a" * 31 + "!", "a b" * 20, "é" * 40):
        assert not is_valid_token_format(bad)
    assert not is_valid_token_format(None)


async def test_invalid_format_never_hits_store() -> None:
    h = Harness()
    r = await call(h, "POST", f"/merchant/{SLUG}/session", token="court")
    assert r.status_code == 401 and r.json()["detail"] == "Lien invalide ou expiré."
    r = await call(h, "POST", f"/merchant/{SLUG}/session", token=None)
    assert r.status_code == 401
    assert h.links.verify_calls == 0


async def test_all_refusals_are_identical_401() -> None:
    h = Harness()
    good = await h.token()
    answers = []
    answers.append(await call(h, "POST", f"/merchant/{SLUG}/session", token=new_token()))  # inconnu
    answers.append(await call(h, "POST", "/merchant/autre-commerce/session", token=good))  # autre slug
    h.links.links[-1]["expires_at"] = datetime.now(UTC) - timedelta(seconds=1)
    answers.append(await call(h, "POST", f"/merchant/{SLUG}/session", token=good))  # expiré
    h.links.links[-1]["expires_at"] = datetime.now(UTC) + timedelta(days=1)
    h.links.links[-1]["revoked_at"] = datetime.now(UTC)
    answers.append(await call(h, "POST", f"/merchant/{SLUG}/session", token=good))  # révoqué
    h.links.links[-1]["revoked_at"] = None
    for st in ("GENERATED", "CHURNED", "DISCARDED"):
        h.links.business["status"] = st
        answers.append(await call(h, "POST", f"/merchant/{SLUG}/session", token=good))
    assert {(r.status_code, r.text) for r in answers} == {(401, '{"detail":"Lien invalide ou expiré."}')}
    h.links.business["status"] = "PAST_DUE"
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=good)).status_code == 200


async def test_new_link_revokes_previous() -> None:
    h = Harness()
    old = await h.token()
    new = await h.token()
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=old)).status_code == 401
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=new)).status_code == 200


# ---------------------------------------------------------------- secrets


async def test_merchant_secret_missing_or_weak_503(monkeypatch: pytest.MonkeyPatch) -> None:
    h = Harness()
    tok = await h.token()
    monkeypatch.setenv("VITRO_MERCHANT_API_SECRET", "court")
    get_settings.cache_clear()
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).status_code == 503
    monkeypatch.setenv("VITRO_MERCHANT_API_SECRET", "")  # vide plutôt que retiré : le .env local ne doit pas le remplir
    get_settings.cache_clear()
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).status_code == 503


async def test_secret_isolation() -> None:
    h = Harness()
    tok = await h.token()
    bad = {"Authorization": "Bearer " + "z" * 40}
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok, headers=bad)).status_code == 401
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok, headers={})).status_code == 401
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok, headers=AUTH_HEADERS)).status_code == 401
    async with h.client() as c:  # le secret marchand n'ouvre aucune route du QG
        r = await c.post(f"/businesses/{SLUG}/merchant-link", headers=MERCHANT_HEADERS)
        assert r.status_code == 401
        assert (await c.get(f"/businesses/{SLUG}/merchant-link", headers=MERCHANT_HEADERS)).status_code == 401
        assert (await c.get("/jobs", headers=MERCHANT_HEADERS)).status_code == 401


# ---------------------------------------------------------------- routes QG


async def test_qg_routes() -> None:
    h = Harness()
    async with h.client() as c:
        assert (await c.get(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)).json() == {
            "active": False, "createdAt": None, "expiresAt": None, "lastUsedAt": None}
        r = await c.post(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)
        assert r.status_code == 201
        body = r.json()
        assert body["url"].startswith(f"https://{SLUG}.{get_settings().preview_base_domain}/gerer?token=")
        exp = datetime.fromisoformat(body["expiresAt"])
        assert timedelta(days=89) < exp - datetime.now(UTC) <= timedelta(days=90)
        state = (await c.get(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)).json()
        assert state["active"] is True and state["lastUsedAt"] is None and token_hash("x") not in str(state)
        assert (await c.delete(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)).json() == {"ok": True}
        assert (await c.get(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)).json()["active"] is False
        assert (await c.post("/businesses/inconnu/merchant-link", headers=AUTH_HEADERS)).status_code == 404
        assert (await c.get("/businesses/inconnu/merchant-link", headers=AUTH_HEADERS)).status_code == 404
        assert (await c.delete("/businesses/inconnu/merchant-link", headers=AUTH_HEADERS)).status_code == 404
        assert (await c.post(f"/businesses/{SLUG}/merchant-link")).status_code == 401
        for st in ("SCRAPED", "GENERATED", "READY_TO_SEND", "CHURNED", "DISCARDED"):
            h.links.business["status"] = st
            r = await c.post(f"/businesses/{SLUG}/merchant-link", headers=AUTH_HEADERS)
            assert r.status_code == 409 and r.json()["detail"] == "Lien réservé aux essais et clients."


# ---------------------------------------------------------------- session


async def test_session_banner_and_photos_left() -> None:
    h = Harness()
    tok = await h.token()
    r = await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)
    body = r.json()
    assert r.status_code == 200 and body["banner"] is None and body["photosLeftToday"] == 10
    assert body["name"] == "Boulangerie Test" and body["status"] == "TRIAL" and "expiresAt" in body
    h.links.banner = {"text": "Fermé", "kind": "closure", "startsOn": end_date(0), "endsOn": end_date(3)}
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["banner"] == {
        "text": "Fermé", "endsOn": end_date(3)}
    h.links.banner = {"text": "Actu", "kind": "info", "endsOn": end_date(3)}
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["banner"] is None
    h.links.banner = {"text": "Vieux", "kind": "closure", "endsOn": (date(2020, 1, 1)).isoformat()}
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["banner"] is None


# ---------------------------------------------------------------- bandeau


@pytest.mark.parametrize("text", ["ab", "x" * 141, "Voir https://exemple.fr", "Visitez www.truc", "écrire à a.fr",
                                  "Site monsite.COM ouvert", "ligne\nbis", "tab\there",
                                  "Infos sur monsite.shop", "Voir ｍｏｎｓｉｔｅ．ｆｒ", "mon\u200bsite.fr",
                                  "caché\u2066ici\u2069", "Réservez sur resa.app"])
async def test_banner_text_rejected(text: str) -> None:
    h = Harness()
    tok = await h.token()
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok,
                   json={"banner": {"text": text, "endsOn": end_date()}})
    assert r.status_code == 422 and h.svc.banners == []


@pytest.mark.parametrize("days", [-1, 61])
async def test_banner_date_rejected(days: int) -> None:
    h = Harness()
    tok = await h.token()
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok,
                   json={"banner": {"text": "Fermé pour congés", "endsOn": end_date(days)}})
    assert r.status_code == 422 and h.svc.banners == []


async def test_banner_unknown_field_and_bad_date() -> None:
    h = Harness()
    tok = await h.token()
    import main as m

    m.MERCHANT_COOLDOWN_SECONDS = 0.0  # le délai de 5 s ne doit pas masquer l'erreur de validation attendue
    try:
        for bad in ({"banner": {"text": "Fermé ok", "endsOn": end_date(), "kind": "urgent"}},
                    {"banner": {"text": "Fermé ok", "endsOn": "2026-13-45"}}, {"autre": 1}):
            assert (await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json=bad)).status_code == 422
    finally:
        m.MERCHANT_COOLDOWN_SECONDS = 5.0


async def test_banner_set_calls_concierge_with_closure(monkeypatch: pytest.MonkeyPatch) -> None:
    h = Harness()
    tok = await h.token()
    h.links.banner = {"text": "Promo", "kind": "info", "endsOn": end_date(9)}  # remplaçable (fermeture prioritaire)
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok,
                   json={"banner": {"text": "  Fermé pour congés  ", "endsOn": end_date(10)}})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert h.svc.banners == [(SLUG, {"text": "Fermé pour congés", "kind": "closure", "startsOn": end_date(0),
                                     "endsOn": end_date(10)}, "commerçant (lien)")]


async def test_banner_removal_rules() -> None:
    import main as m

    h = Harness()
    tok = await h.token()
    m.MERCHANT_COOLDOWN_SECONDS = 0.0
    try:
        r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json={"banner": None})
        assert r.status_code == 409 and r.json()["detail"] == "Aucun bandeau de fermeture à retirer."
        h.links.banner = {"text": "Actu", "kind": "info", "endsOn": end_date(2)}
        assert (await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json={"banner": None})).status_code == 409
        h.links.banner = {"text": "Fermé", "kind": "closure", "endsOn": end_date(2)}
        r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json={"banner": None})
        assert r.status_code == 200 and h.svc.banners == [(SLUG, None, "commerçant (lien)")]
    finally:
        m.MERCHANT_COOLDOWN_SECONDS = 5.0


async def test_banner_cooldown_and_token_checked_before_body() -> None:
    h = Harness()
    tok = await h.token()
    ok = {"banner": {"text": "Fermé pour congés", "endsOn": end_date()}}
    assert (await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json=ok)).status_code == 200
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json=ok)
    assert r.status_code == 429 and r.json()["detail"] == "Patientez quelques secondes."
    # Jeton refusé AVANT de lire un corps invalide : 401, pas 422.
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=new_token(), content=b"pas du json")
    assert r.status_code == 401


# ---------------------------------------------------------------- photo


async def test_photo_success_and_job_params() -> None:
    h = Harness()
    tok = await h.token()
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json("vitrine.jpg"))
    assert r.status_code == 200 and r.json() == {"ok": True, "photosLeftToday": 9}
    assert h.svc.photos == ["vitrine.jpg"]
    job = next(iter(h.jobs.jobs.values()))
    assert job.params == {"slug": SLUG, "photo": "vitrine.jpg", "source": "merchant"}
    assert job.requested_by is None and job.status == "SUCCEEDED"


async def test_photo_daily_quota_10() -> None:
    import main as m

    h = Harness()
    tok = await h.token()
    m.MERCHANT_COOLDOWN_SECONDS = 0.0
    try:
        for i in range(10):
            assert (await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json(f"{i}.jpg"))
                    ).status_code == 200
        r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json("11.jpg"))
        assert r.status_code == 429 and r.json()["detail"] == "Limite de 10 photos par jour atteinte."
        assert len(h.svc.photos) == 10
        assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["photosLeftToday"] == 0
    finally:
        m.MERCHANT_COOLDOWN_SECONDS = 5.0


async def test_photo_cooldown() -> None:
    h = Harness()
    tok = await h.token()
    assert (await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())).status_code == 200
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())
    assert r.status_code == 429 and r.json()["detail"] == "Patientez quelques secondes."


async def test_photo_budget_hides_amounts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.001")
    get_settings.cache_clear()
    h = Harness()
    tok = await h.token()
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())
    assert r.status_code == 503
    assert r.json()["detail"] == "Envoi indisponible pour le moment, réessayez plus tard."
    assert "$" not in r.text and h.svc.photos == []


async def test_photo_too_large_refused_before_decoding() -> None:
    h = Harness()
    tok = await h.token()
    big = b'{"filename":"a.jpg","content_type":"image/jpeg","data_base64":"' + b"A" * (MAX_PHOTO_REQUEST_BYTES + 10) + b'"}'
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, content=big,
                   headers={**MERCHANT_HEADERS, "Content-Type": "application/json"})
    assert r.status_code == 413 and h.svc.photos == [] and h.jobs.jobs == {}


async def test_photo_token_checked_before_body() -> None:
    h = Harness()
    big = b"A" * (MAX_PHOTO_REQUEST_BYTES + 10)
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=new_token(), content=big)
    assert r.status_code == 401 and h.jobs.jobs == {}


async def test_photo_errors_are_generic() -> None:
    h = Harness()
    tok = await h.token()
    h.svc.fail_photo = True
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())
    assert r.status_code == 422 and "secret interne" not in r.text
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json={"nope": 1})
    assert r.status_code in (422, 429)


# ---------------------------------------------------------------- journaux


async def test_token_never_logged(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    h = Harness()
    tok = await h.token()
    await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)
    await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok,
               json={"banner": {"text": "Fermé pour congés", "endsOn": end_date()}})
    await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())
    await call(h, "POST", f"/merchant/{SLUG}/session", token=new_token())
    logs = caplog.text
    assert tok not in logs and token_hash(tok) not in logs
    assert uuid.UUID(BID)  # sanity


# ---------------------------------------------------------------- relecture : v1, bibliothèque, faux positifs


@pytest.mark.parametrize("text", ["Fermé pour congés. De retour le 15", "Fermeture exceptionnelle le 12.12",
                                  "Ouvert dès 7h30. Merci !"])
async def test_banner_ordinary_text_accepted(text: str) -> None:
    h = Harness()
    tok = await h.token()
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok, json={"banner": {"text": text, "endsOn": end_date()}})
    assert r.status_code == 200


async def test_banner_refused_on_v1_site() -> None:
    h = Harness()
    tok = await h.token()
    h.links.banner_supported = False
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["bannerSupported"] is False
    r = await call(h, "PUT", f"/merchant/{SLUG}/banner", token=tok,
                   json={"banner": {"text": "Fermé pour congés", "endsOn": end_date()}})
    assert r.status_code == 409 and r.json()["detail"] == "Bandeau indisponible sur ce site." and h.svc.banners == []


async def test_photo_library_full() -> None:
    h = Harness()
    tok = await h.token()
    h.links.uploads = 30
    assert (await call(h, "POST", f"/merchant/{SLUG}/session", token=tok)).json()["photosLeftToday"] == 0
    r = await call(h, "POST", f"/merchant/{SLUG}/photo", token=tok, json=photo_json())
    assert r.status_code == 409 and r.json()["detail"] == "Bibliothèque de photos pleine." and h.svc.photos == []
    job = next(iter(h.jobs.jobs.values()), None)
    assert job is None or job.status != "SUCCEEDED"
