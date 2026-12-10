"""Branchement de domaine : normalisation, fournisseur, diagnostic, route (aucun appel réseau réel)."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

import core.domains as domains
import main
from core.config import get_settings
from core.domains import DnsLookupError, InvalidDomainError, detect_provider, diagnose, normalize_domain
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore
from tests.test_config_check import patch_settings

REAL_CLIENT = httpx.AsyncClient


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    monkeypatch.delenv("VITRO_MARKETING_DOMAIN", raising=False)
    get_settings.cache_clear()


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://www.Boulangerie-Martin.fr/contact", "boulangerie-martin.fr"),
        ("  WWW.exemple.com. ", "exemple.com"),
        ("http://exemple.fr:8080/a?b=1", "exemple.fr"),
        ("xn--caf-dma.fr", "xn--caf-dma.fr"),
        ("exemple.co.uk", "exemple.co.uk"),
    ],
)
def test_normalize_valid(raw: str, expected: str) -> None:
    assert normalize_domain(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["", "   ", "café.fr", "127.0.0.1", "localhost", "monsite", "-a.fr", "a_b.fr", "a..fr", "x" * 64 + ".fr",
     ("a" * 60 + ".") * 5 + "fr", "vitrino.test", "https://www.vitrino.test", "boulangerie.vitrino.test", "exemple.123"],
)
def test_normalize_invalid(raw: str) -> None:
    with pytest.raises(InvalidDomainError):
        normalize_domain(raw)


def test_normalize_rejects_marketing_domain(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_MARKETING_DOMAIN", "marque.fr")
    get_settings.cache_clear()
    with pytest.raises(InvalidDomainError):
        normalize_domain("sub.marque.fr")


@pytest.mark.parametrize(
    ("ns", "key"),
    [
        (["dns200.anycast.me."], "ovh"),
        (["ns1.ui-dns.com"], "ionos"),
        (["ns1.gandi.net"], "gandi"),
        (["ns01.domaincontrol.com"], "godaddy"),
        (["ns1.dns-parking.com"], "hostinger"),
        (["ns1.hostinger.fr"], "hostinger"),
        (["ns1.lwsdns.com"], "lws"),
        (["ns1.o2switch.net"], "o2switch"),
        (["bob.ns.cloudflare.com"], "cloudflare"),
        (["ns-cloud-a1.googledomains.com"], "google"),
        (["ns1.wixdns.net"], "wix"),
        (["ns1.inconnu.example"], "other"),
        ([], "other"),
    ],
)
def test_detect_provider(ns: list[str], key: str) -> None:
    assert detect_provider(ns)["key"] == key


def test_provider_labels() -> None:
    assert detect_provider(["x.squarespacedns.com"])["label"] == "Squarespace (ex-Google Domains)"
    assert detect_provider(["x.nowhere.example"]) == {"key": "other", "label": "Autre"}


def recs(*, www_a: list[str] | None = None, www_cname: list[str] | None = None, mx: bool = False,
         exists: bool = True) -> dict[str, Any]:
    return {
        "exists": exists,
        "nameservers": [],
        "apex": {"a": ["1.1.1.1"], "aaaa": [], "cname": []},
        "www": {"a": www_a or [], "aaaa": [], "cname": www_cname or []},
        "hasMail": mx,
    }


def test_diagnose_no_target() -> None:
    assert diagnose(recs(), None)[0] == "NO_TARGET"


def test_diagnose_missing_domain() -> None:
    status, problems, _ = diagnose(recs(exists=False), "cname.vitro.test")
    assert status == "TO_FIX"
    assert problems == ["Domaine introuvable : vérifiez l'orthographe ou qu'il est bien acheté."]


def test_diagnose_connected_ignores_case_and_trailing_dot() -> None:
    assert diagnose(recs(www_cname=["cname.vitro.test"]), "CNAME.Vitro.test.")[0] == "CONNECTED"


def test_diagnose_pending() -> None:
    assert diagnose(recs(), "cname.vitro.test") == ("PENDING", [], [])


def test_diagnose_a_record() -> None:
    status, problems, _ = diagnose(recs(www_a=["1.2.3.4"]), "cname.vitro.test")
    assert status == "TO_FIX"
    assert "1.2.3.4" in problems[0] and "ancien site" in problems[0] and "CNAME" in problems[0]


def test_diagnose_other_cname() -> None:
    status, problems, _ = diagnose(recs(www_cname=["autre.example"]), "cname.vitro.test")
    assert status == "TO_FIX"
    assert "autre.example" in problems[0]


def test_diagnose_mail_note_in_every_status() -> None:
    for r in (recs(mx=True), recs(mx=True, www_cname=["t.fr"]), recs(mx=True, www_a=["1.2.3.4"])):
        assert "Messagerie détectée : ne modifiez pas les lignes MX." in diagnose(r, "t.fr")[2]


# --- Route -------------------------------------------------------------------------------------------


def client_for() -> httpx.AsyncClient:
    app = main.create_app(store=InMemoryJobStore())  # type: ignore[arg-type]
    return REAL_CLIENT(transport=httpx.ASGITransport(app=app), base_url="http://test")


def fake_dns(monkeypatch: pytest.MonkeyPatch, calls: list[str]) -> None:
    async def resolve(apex: str) -> dict[str, Any]:
        calls.append(apex)
        return {
            "exists": True,
            "nameservers": ["dns1.anycast.me"],
            "apex": {"a": ["1.2.3.4"], "aaaa": [], "cname": []},
            "www": {"a": [], "aaaa": [], "cname": ["cname.vitro.test"]},
            "hasMail": True,
        }

    async def registrar(apex: str) -> str | None:
        return "OVH SAS"

    monkeypatch.setattr(domains, "resolve_records", resolve)
    monkeypatch.setattr(domains, "fetch_registrar", registrar)


async def test_route_requires_auth() -> None:
    async with client_for() as client:
        assert (await client.get("/domains/inspect", params={"domain": "exemple.fr"})).status_code == 401


async def test_route_invalid_domain_422(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(monkeypatch, VITRO_DASHBOARD_API_SECRET=TEST_SECRET)
    async with client_for() as client:
        resp = await client.get("/domains/inspect", params={"domain": "127.0.0.1"}, headers=AUTH_HEADERS)
    assert resp.status_code == 422
    assert "adresse IP" in resp.json()["detail"]


async def test_route_ok_and_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(
        monkeypatch, VITRO_DASHBOARD_API_SECRET=TEST_SECRET, VITRO_CUSTOM_DOMAIN_CNAME_TARGET="cname.vitro.test"
    )
    calls: list[str] = []
    fake_dns(monkeypatch, calls)
    async with client_for() as client:
        params = {"domain": "https://www.Exemple.fr/x"}
        first = await client.get("/domains/inspect", params=params, headers=AUTH_HEADERS)
        await client.get("/domains/inspect", params=params, headers=AUTH_HEADERS)
        assert calls == ["exemple.fr"]  # second appel servi par le cache
        await client.get("/domains/inspect", params={**params, "fresh": "1"}, headers=AUTH_HEADERS)
        assert calls == ["exemple.fr", "exemple.fr"]
    body = first.json()
    assert first.status_code == 200
    assert body["domain"] == "exemple.fr"
    assert body["canonical"] == "www.exemple.fr"
    assert body["provider"] == {"key": "ovh", "label": "OVH"}
    assert body["registrar"] == "OVH SAS"
    assert body["status"] == "CONNECTED"
    assert body["hasMail"] is True
    assert body["target"] == "cname.vitro.test"
    assert body["records"]["www"]["cname"] == ["cname.vitro.test"]
    assert body["notes"] == ["Messagerie détectée : ne modifiez pas les lignes MX."]
    assert set(body) == {"domain", "canonical", "provider", "registrar", "nameservers", "records", "hasMail",
                         "target", "status", "problems", "notes", "checkedAt"}


async def test_route_dns_failure_502(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(monkeypatch, VITRO_DASHBOARD_API_SECRET=TEST_SECRET)

    async def boom(apex: str) -> dict[str, Any]:
        raise DnsLookupError("down")

    async def registrar(apex: str) -> str | None:
        return None

    monkeypatch.setattr(domains, "resolve_records", boom)
    monkeypatch.setattr(domains, "fetch_registrar", registrar)
    async with client_for() as client:
        resp = await client.get("/domains/inspect", params={"domain": "exemple.fr"}, headers=AUTH_HEADERS)
    assert resp.status_code == 502
    assert "indisponible" in resp.json()["detail"]


# --- DoH / RDAP simulés par transport -----------------------------------------------------------------


def mock_http(monkeypatch: pytest.MonkeyPatch, handler: Any) -> None:
    def factory(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(handler)
        return REAL_CLIENT(*args, **kwargs)

    monkeypatch.setattr(domains.httpx, "AsyncClient", factory)


async def test_rdap_failure_gives_null_registrar(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_http(monkeypatch, lambda req: httpx.Response(500))
    assert await domains.fetch_registrar("exemple.fr") is None


async def test_rdap_registrar_name(monkeypatch: pytest.MonkeyPatch) -> None:
    body = {"entities": [{"roles": ["registrar"], "vcardArray": ["vcard", [["fn", {}, "text", "Gandi SAS"]]]}]}
    mock_http(monkeypatch, lambda req: httpx.Response(200, json=body))
    assert await domains.fetch_registrar("exemple.fr") == "Gandi SAS"


async def test_rdap_refuses_http_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_http(monkeypatch, lambda req: httpx.Response(302, headers={"location": "http://evil.example/x"}))
    assert await domains.fetch_registrar("exemple.fr") is None


async def test_resolve_records_nxdomain_and_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_sleep(_: float) -> None:
        return None

    monkeypatch.setattr(domains.asyncio, "sleep", no_sleep)
    hits: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        hits.append(req.url.host)
        return httpx.Response(200, json={"Status": 3})

    mock_http(monkeypatch, handler)
    records = await domains.resolve_records("inexistant.fr")
    assert records["exists"] is False
    assert set(hits) == {"cloudflare-dns.com"}


async def test_resolve_records_all_5xx_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_sleep(_: float) -> None:
        return None

    monkeypatch.setattr(domains.asyncio, "sleep", no_sleep)
    mock_http(monkeypatch, lambda req: httpx.Response(503))
    with pytest.raises(DnsLookupError):
        await domains.resolve_records("exemple.fr")


# --- Ajouts après relecture -----------------------------------------------------------------------------


@pytest.mark.parametrize("raw", ["blog.martin.fr", "a.salon.asso.fr", "exemple.a"])
def test_normalize_rejects_subdomain_and_short_tld(raw: str) -> None:
    with pytest.raises(InvalidDomainError):
        normalize_domain(raw)


@pytest.mark.parametrize(("raw", "expected"), [("www.www.martin.fr", "martin.fr"), ("salon.asso.fr", "salon.asso.fr")])
def test_normalize_second_level_and_repeated_www(raw: str, expected: str) -> None:
    assert normalize_domain(raw) == expected


async def test_servfail_is_an_error_not_pending(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_http(monkeypatch, lambda req: httpx.Response(200, json={"Status": 2}))
    with pytest.raises(DnsLookupError):
        await domains.resolve_records("exemple.fr")


def test_diagnose_cloudflare_note() -> None:
    records = recs(www_a=["104.21.1.1"])
    records["provider"] = "cloudflare"
    status, _, notes = diagnose(records, "cible.exemple.fr")
    assert status == "TO_FIX"
    assert any("nuage orange" in n for n in notes)
