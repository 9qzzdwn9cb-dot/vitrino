"""Étape 67 : audit mobile détaillé, constats ancien site / démo, route POST /businesses/{slug}/old-site-audit."""

from __future__ import annotations

import asyncio

import base64
import copy
import json
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

import main as main_module
from core.config import get_settings
from core.site_compare import DemoFacts, build_comparison, demo_facts, fr_number
from integrations import pagespeed
from integrations.pagespeed import MobileAudit, PageSpeedError, mobile_audit
from main import is_public_host
from schemas.site_config import SiteConfig
from tests.test_concierge import BIZ_ID, FakeRepo, api, configure_secret, make_config  # noqa: F401

FIXTURE = Path(__file__).parent / "fixtures" / "pagespeed_mobile.json"
ADMIN = {"X-Vitro-Admin": "alex@vitro.test"}
NOW = datetime(2026, 12, 1, 23, 30, tzinfo=UTC)  # 00h30 le 2 décembre à Paris
JPEG = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xd9").decode()


def fixture() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text())


def client_for(payload: Any, status: int = 200) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(status, json=payload)))


FACTS = DemoFacts(has_phone=True, has_hours=True, review_count=87, has_booking=False)


def audit(**kw: Any) -> MobileAudit:
    base: dict[str, Any] = {"score": 52}
    base.update(kw)
    return MobileAudit(**base)


# --- pagespeed.mobile_audit ---------------------------------------------------------------------------------


async def test_fixture_is_parsed() -> None:
    async with client_for(fixture()) as client:
        result = await mobile_audit(client, "https://www.exemple.fr", "k")
    assert result.score == 52 and not result.unreachable
    assert result.lcp_seconds == 34.6
    assert result.page_weight_kb == 8891  # 8 890 612 octets / 1000 (ko décimaux, comme les Mo affichés)
    assert result.mobile_viewport is True
    assert result.final_url == "https://www.exemple.fr/"
    assert result.screenshot is not None and result.screenshot.startswith("data:image/jpeg;base64,")


@pytest.mark.parametrize("shot", [
    "data:image/png;base64,AAAA",  # mauvais type
    "data:image/jpeg;base64,@@@@",  # base64 invalide
    "data:image/jpeg;base64,",  # vide
    "data:image/jpeg;base64," + "A" * 300_000,  # trop long
    "https://exemple.fr/a.jpg",
])
async def test_bad_screenshot_is_dropped(shot: str) -> None:
    data = fixture()
    data["lighthouseResult"]["audits"]["final-screenshot"]["details"]["data"] = shot
    async with client_for(data) as client:
        assert (await mobile_audit(client, "https://x.fr", "k")).screenshot is None


async def test_webp_screenshot_is_kept_and_missing_measures_stay_none() -> None:
    data = {"lighthouseResult": {"categories": {"performance": {"score": 0.9}}, "audits": {
        "final-screenshot": {"details": {"data": "data:image/webp;base64,QUJD"}}}}}
    async with client_for(data) as client:
        result = await mobile_audit(client, "https://x.fr", "k")
    assert result.screenshot == "data:image/webp;base64,QUJD"
    assert (result.lcp_seconds, result.page_weight_kb, result.mobile_viewport, result.final_url) == (None,) * 4


async def test_viewport_zero_is_false() -> None:
    data = fixture()
    data["lighthouseResult"]["audits"]["viewport-insight"]["score"] = 0
    async with client_for(data) as client:
        assert (await mobile_audit(client, "https://x.fr", "k")).mobile_viewport is False


async def test_unreachable_by_marker_and_by_missing_score() -> None:
    async with client_for({"error": {"message": "FAILED_DOCUMENT_REQUEST"}}, 400) as client:
        result = await mobile_audit(client, "https://x.fr", "k")
    assert result.unreachable and result.score == 0 and result.lcp_seconds is None
    async with client_for({"lighthouseResult": {"categories": {"performance": {"score": None}}}}) as client:
        assert (await mobile_audit(client, "https://x.fr", "k")).unreachable


async def test_our_side_error_raises() -> None:
    async with client_for({"error": {"message": "API key not valid"}}, 403) as client:
        with pytest.raises(PageSpeedError):
            await mobile_audit(client, "https://x.fr", "k")


# --- constats ------------------------------------------------------------------------------------------------


def kinds(comp: Any, side: str) -> list[str]:
    return [f.kind for f in comp.findings if f.side == side]


def test_old_findings_full() -> None:
    old = audit(lcp_seconds=34.6, page_weight_kb=8681, mobile_viewport=False, final_url="http://x.fr/")
    comp = build_comparison(old, 48, FACTS, None, NOW)
    assert kinds(comp, "old") == ["slow", "heavy", "no_viewport", "not_https", "score"]
    texts = {f.kind: f.text for f in comp.findings}
    assert texts["slow"] == "Sur mobile, l'élément principal s'affiche en 34,6 s (Google recommande moins de 2,5 s)."
    assert texts["heavy"] == "La page pèse 8,7 Mo sur mobile."
    assert texts["score"] == "Score mobile Google : 52/100."


def test_thresholds() -> None:
    low = build_comparison(audit(lcp_seconds=3.9, page_weight_kb=2999, mobile_viewport=True, final_url="https://x.fr"),
                           None, FACTS, None, NOW)
    assert kinds(low, "old") == ["score"]
    edge = build_comparison(audit(lcp_seconds=4.0, page_weight_kb=3000), None, FACTS, None, NOW)
    assert kinds(edge, "old") == ["slow", "heavy", "score"]


def test_none_measures_give_no_finding() -> None:
    comp = build_comparison(audit(), None, FACTS, None, NOW)
    assert kinds(comp, "old") == ["score"]


def test_unreachable_has_only_that_finding() -> None:
    comp = build_comparison(MobileAudit(score=0, unreachable=True), None, FACTS, None, NOW)
    assert kinds(comp, "old") == ["unreachable"]
    assert "Google n'a pas pu le charger" in comp.share_text


def test_demo_findings_and_score_only_when_measured() -> None:
    facts = DemoFacts(has_phone=True, has_hours=True, review_count=1234, has_booking=True)
    comp = build_comparison(None, None, facts, 91, NOW)
    assert kinds(comp, "demo") == ["call_button", "hours", "reviews", "booking", "demo_score"]
    assert next(f.text for f in comp.findings if f.kind == "reviews") == "1 234 avis Google affichés."
    bare = build_comparison(None, None, DemoFacts(has_phone=False, has_hours=False, review_count=0, has_booking=False),
                            None, NOW)
    assert bare.findings == [] and bare.share_text == ""


def test_french_numbers() -> None:
    assert fr_number(34.6) == "34,6" and fr_number(1234, 0) == "1 234" and fr_number(8.7) == "8,7"


def test_demo_facts_from_real_config() -> None:
    cfg = SiteConfig.model_validate(make_config())
    assert demo_facts(cfg) == DemoFacts(has_phone=True, has_hours=True, review_count=87, has_booking=False)
    raw = make_config()
    raw["hero"]["ctaLink"] = "https://www.planity.com/x"
    raw["practicalInfo"]["hours"] = ["Horaires : nous contacter"]
    facts = demo_facts(SiteConfig.model_validate(raw))
    assert (facts.has_phone, facts.has_hours, facts.has_booking) == (False, False, True)


def test_demo_facts_maps_fallback_is_not_booking() -> None:
    # Sans téléphone ni partenaire, le bouton mène à un itinéraire Google Maps : ni appel, ni réservation.
    raw = make_config()
    raw["hero"]["ctaLink"] = "https://www.google.com/maps/search/?api=1&query=1+rue+X"
    facts = demo_facts(SiteConfig.model_validate(raw))
    assert (facts.has_phone, facts.has_booking) == (False, False)


# --- texte à copier -------------------------------------------------------------------------------------------


def test_share_text_rules() -> None:
    old = audit(lcp_seconds=34.6, page_weight_kb=8681, mobile_viewport=False)
    text = build_comparison(old, None, FACTS, 90, NOW).share_text
    assert len(text) <= 400
    assert "02/12/2026" in text  # date de Paris, pas UTC
    for forbidden in ("http", "€", "www", "STOP", "Vitro"):
        assert forbidden not in text
    assert "34,6 s" in text and "Score mobile Google : 52/100" not in text.split("\n")[0].replace("34,6", "")
    assert "Bouton Appeler" in text and "87 avis Google" in text
    assert "90/100" not in text  # le score de la démo n'entre pas dans le texte à copier


def test_share_text_keeps_two_strongest_in_order() -> None:
    old = audit(lcp_seconds=10.0, page_weight_kb=5000, mobile_viewport=False)
    first = build_comparison(old, None, FACTS, None, NOW).share_text.split("\n")[0]
    assert "10,0 s" in first and "pas optimisé pour les téléphones" in first and "pèse" not in first


def test_share_text_without_old_site_is_only_new_version() -> None:
    text = build_comparison(None, None, FACTS, None, NOW).share_text
    assert text.startswith("Nouvelle version") and "Ancien site" not in text


# --- hôte public ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("host,expected", [
    ("boulangerie.vitro.example.com", True), ("demo.localhost", False), ("localhost", False), ("127.0.0.1", False),
    ("demo.test", False), ("192.168.1.2", False), ("8.8.8.8", True), ("", False),
])
def test_is_public_host(host: str, expected: bool) -> None:
    assert is_public_host(host) is expected


# --- route ---------------------------------------------------------------------------------------------------


class FakePsi:
    def __init__(self, results: dict[str, MobileAudit | Exception]) -> None:
        self.results = results
        self.calls: list[str] = []

    async def __call__(self, client: Any, url: str, api_key: str) -> MobileAudit:
        self.calls.append(url)
        result = self.results.get(url) or self.results["*"]
        if isinstance(result, Exception):
            raise result
        return result


def old_audit() -> MobileAudit:
    return audit(lcp_seconds=12.3, page_weight_kb=4000, mobile_viewport=True, final_url="https://ancien.fr/",
                 screenshot=JPEG)


@pytest.fixture
def psi(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakePsi]:
    fake = FakePsi({"https://ancien.fr": old_audit(), "*": audit(score=88)})
    monkeypatch.setattr(pagespeed, "mobile_audit", fake)
    monkeypatch.setenv("VITRO_PAGESPEED_API_KEY", "test-key")
    monkeypatch.setenv("VITRO_PREVIEW_BASE_DOMAIN", "vitro.example.com")
    get_settings.cache_clear()
    yield fake
    get_settings.cache_clear()


def repo_with_old(url: str | None = "https://ancien.fr", score: int | None = 48) -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["old_website_url"] = url
    repo.businesses[BIZ_ID]["audit_score"] = score
    return repo


async def post(client: Any, slug: str = "dupont") -> Any:
    return await client.post(f"/businesses/{slug}/old-site-audit", headers=ADMIN)


async def test_requires_token() -> None:
    async with api(repo=repo_with_old()) as (client, *_):
        resp = await client.post("/businesses/dupont/old-site-audit", headers={"Authorization": "Bearer faux"})
        assert resp.status_code == 401
        assert (await client.post("/businesses/dupont/old-site-audit", headers={"Authorization": ""})).status_code == 401


async def test_unknown_business_404(psi: FakePsi) -> None:
    async with api(repo=repo_with_old()) as (client, *_):
        assert (await post(client, "inconnu")).status_code == 404
    assert psi.calls == []


async def test_no_site_config_409(psi: FakePsi) -> None:
    repo = repo_with_old()
    repo.businesses[BIZ_ID]["site_config"] = None
    async with api(repo=repo) as (client, *_):
        resp = await post(client)
        assert resp.status_code == 409 and "site" in resp.json()["detail"]


async def test_success_camel_case_and_nothing_stored(psi: FakePsi) -> None:
    repo = repo_with_old()
    before = copy.deepcopy(repo.businesses)
    async with api(repo=repo) as (client, repo, *_):
        resp = await post(client)
        assert resp.status_code == 200
        body = resp.json()
        assert repo.businesses == before  # rien d'écrit, audit_score intact
    assert body["huntScore"] == 48 and body["measuredAt"].endswith("Z")
    assert body["oldSite"] == {"url": "https://ancien.fr", "score": 52, "unreachable": False, "screenshot": JPEG,
                               "lcpSeconds": 12.3, "pageWeightKb": 4000, "mobileViewport": True, "https": True}
    assert body["demo"] == {"url": "https://dupont.vitro.example.com", "measurable": True, "score": 88}
    assert {f["side"] for f in body["findings"]} == {"old", "demo"}
    assert set(psi.calls) == {"https://ancien.fr", "https://dupont.vitro.example.com"}
    assert "http" not in body["shareText"] and len(body["shareText"]) <= 400


async def test_without_old_site_measures_public_demo_only(psi: FakePsi) -> None:
    async with api(repo=repo_with_old(None, None)) as (client, *_):
        resp = await post(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["oldSite"] is None and body["huntScore"] is None
    assert body["demo"] == {"url": "https://dupont.vitro.example.com", "measurable": True, "score": 88}
    assert psi.calls == ["https://dupont.vitro.example.com"]
    assert body["shareText"].startswith("Nouvelle version")


async def test_without_old_site_local_demo_no_psi_call(psi: FakePsi, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_PREVIEW_BASE_DOMAIN", "localhost:3000")
    async with api(repo=repo_with_old(None, None)) as (client, *_):
        resp = await post(client)
        again = await post(client)
    assert resp.status_code == 200 and again.status_code == 200  # aucun appel Google : pas de délai imposé
    assert resp.json()["demo"]["measurable"] is False and resp.json()["demo"]["score"] is None
    assert psi.calls == []


async def test_without_old_site_or_key_demo_not_measurable(psi: FakePsi, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VITRO_PAGESPEED_API_KEY")
    monkeypatch.setattr(main_module, "get_settings", lambda: get_settings().model_copy(update={"pagespeed_api_key": None}))
    async with api(repo=repo_with_old(None, None)) as (client, *_):
        resp = await post(client)
    assert resp.status_code == 200
    assert resp.json()["demo"]["measurable"] is False and psi.calls == []


async def test_unreachable_demo_is_not_a_zero_score(psi: FakePsi) -> None:
    psi.results["https://dupont.vitro.example.com"] = MobileAudit(score=0, unreachable=True)
    async with api(repo=repo_with_old()) as (client, *_):
        resp = await post(client)
    body = resp.json()
    assert resp.status_code == 200 and body["demo"]["score"] is None
    assert "demo_score" not in [f["kind"] for f in body["findings"]]


async def test_timeout_502_frees_slot(psi: FakePsi, monkeypatch: pytest.MonkeyPatch) -> None:
    async def slow(client: Any, url: str, api_key: str) -> MobileAudit:
        await asyncio.sleep(1)
        return old_audit()

    monkeypatch.setattr(main_module, "AUDIT_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(pagespeed, "mobile_audit", slow)
    async with api(repo=repo_with_old()) as (client, *_):
        first = await post(client)
        monkeypatch.setattr(pagespeed, "mobile_audit", psi)
        second = await post(client)
    assert first.status_code == 502 and second.status_code == 200


async def test_missing_key_503(psi: FakePsi, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VITRO_PAGESPEED_API_KEY")
    monkeypatch.setattr(main_module, "get_settings", lambda: get_settings().model_copy(update={"pagespeed_api_key": None}))
    async with api(repo=repo_with_old()) as (client, *_):
        resp = await post(client)
    assert resp.status_code == 503 and "clé pagespeed manquante" in resp.json()["detail"].lower()
    assert psi.calls == []


async def test_bad_old_url_scheme_422(psi: FakePsi) -> None:
    async with api(repo=repo_with_old("ftp://ancien.fr")) as (client, *_):
        assert (await post(client)).status_code == 422
    assert psi.calls == []


async def test_second_call_within_ten_minutes_429(psi: FakePsi) -> None:
    async with api(repo=repo_with_old()) as (client, *_):
        assert (await post(client)).status_code == 200
        resp = await post(client)
        assert resp.status_code == 429
        wait = resp.json()["detail"]["retryAfterSeconds"]
        assert 1 <= wait <= 600


async def test_psi_failure_502_frees_the_slot(psi: FakePsi) -> None:
    psi.results["https://ancien.fr"] = PageSpeedError("panne")
    async with api(repo=repo_with_old()) as (client, *_):
        assert (await post(client)).status_code == 502
        psi.results["https://ancien.fr"] = old_audit()
        assert (await post(client)).status_code == 200


async def test_local_preview_domain_not_measured(psi: FakePsi, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_PREVIEW_BASE_DOMAIN", "localhost")
    get_settings.cache_clear()
    async with api(repo=repo_with_old()) as (client, *_):
        body = (await post(client)).json()
    assert body["demo"]["measurable"] is False and body["demo"]["score"] is None
    assert psi.calls == ["https://ancien.fr"]


async def test_demo_measure_failure_is_tolerated(psi: FakePsi) -> None:
    psi.results["*"] = PageSpeedError("quota")
    async with api(repo=repo_with_old()) as (client, *_):
        resp = await post(client)
    assert resp.status_code == 200 and resp.json()["demo"]["score"] is None and resp.json()["oldSite"]["score"] == 52
