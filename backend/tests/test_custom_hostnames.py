"""Certificats des domaines clients (Cloudflare for SaaS) : client API, état, routes, nettoyage (aucun appel réseau)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest

import core.custom_hostnames as ch
import main as main_module
from core.config import get_settings
from integrations import cloudflare_saas as cf
from integrations.cloudflare_saas import CloudflareError, CloudflareSaas, CustomHostname
from tests.test_concierge import BIZ_ID, FakeRepo, api, configure_secret  # noqa: F401

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
ZONE = "0123456789abcdef0123456789abcdef"
HEADERS = {"X-Vitro-Admin": "alex@vitro.test"}


def result(hostname: str, status: str = "pending", ssl: str = "pending_validation", hid: str = "h1",
           created: str = "2026-12-10T10:00:00Z", **extra: Any) -> dict[str, Any]:
    return {"id": hid, "hostname": hostname, "status": status, "ssl": {"status": ssl, **extra.pop("ssl_extra", {})},
            "created_at": created, **extra}


class Cf:
    """Faux serveur Cloudflare : noms en mémoire, journal des requêtes, échecs programmables."""

    def __init__(self) -> None:
        self.hostnames: list[dict[str, Any]] = []
        self.requests: list[httpx.Request] = []
        self.fail: list[int] = []

    def client(self) -> httpx.AsyncClient:
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            if self.fail:
                return httpx.Response(self.fail.pop(0), json={"success": False, "errors": [{"message": "boom"}]})
            if request.method == "GET":
                name = request.url.params.get("hostname")
                found = [h for h in self.hostnames if name is None or h["hostname"] == name]
                return httpx.Response(200, json={"success": True, "result": found,
                                                 "result_info": {"total_pages": 1}})
            if request.method == "POST":
                body = json.loads(request.content)
                created = result(body["hostname"], hid=f"h{len(self.hostnames) + 1}")
                self.hostnames.append(created)
                return httpx.Response(200, json={"success": True, "result": created})
            if request.method == "DELETE":
                hid = request.url.path.rsplit("/", 1)[1]
                self.hostnames = [h for h in self.hostnames if h["id"] != hid]
                return httpx.Response(200, json={"success": True, "result": {"id": hid}})
            return httpx.Response(405)

        return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.fixture(autouse=True)
def _fast(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cf, "BACKOFF_SECONDS", 0)


# --- client API -------------------------------------------------------------------------------------------------------


async def test_ensure_creates_once_with_http_dv_and_token() -> None:
    server = Cf()
    async with server.client() as http:
        saas = CloudflareSaas(http, "tok", ZONE)
        first = await saas.ensure("www.boulangerie.fr")
        second = await saas.ensure("www.boulangerie.fr")
    assert first.id == second.id and len(server.hostnames) == 1
    post = next(r for r in server.requests if r.method == "POST")
    assert json.loads(post.content) == {"hostname": "www.boulangerie.fr", "ssl": {"method": "http", "type": "dv"}}
    assert post.headers["Authorization"] == "Bearer tok" and f"/zones/{ZONE}/custom_hostnames" in str(post.url)


async def test_retries_on_5xx_then_fails_cleanly_on_4xx() -> None:
    server = Cf()
    server.fail = [503, 503]
    async with server.client() as http:
        assert await CloudflareSaas(http, "tok", ZONE).find("www.a.fr") is None
    server.fail = [403]
    async with server.client() as http:
        with pytest.raises(CloudflareError) as exc:
            await CloudflareSaas(http, "tok", ZONE).find("www.a.fr")
    assert exc.value.status_code == 403 and "tok" not in str(exc.value)


async def test_remove() -> None:
    server = Cf()
    server.hostnames = [result("www.a.fr", hid="x1")]
    async with server.client() as http:
        saas = CloudflareSaas(http, "tok", ZONE)
        assert await saas.remove("www.a.fr") and server.hostnames == []
        assert not await saas.remove("www.a.fr")


# --- état -------------------------------------------------------------------------------------------------------------


def test_certificate_view_states() -> None:
    def h(status: str, ssl: str, errors: tuple[str, ...] = ()) -> CustomHostname:
        return CustomHostname(id="1", hostname="www.a.fr", status=status, ssl_status=ssl, errors=errors)

    assert ch.certificate_view(None, enabled=False)["state"] == "disabled"
    assert ch.certificate_view(None)["state"] == "missing"
    assert ch.certificate_view(h("active", "active"))["state"] == "active"
    assert ch.certificate_view(h("pending", "pending_validation"))["state"] == "pending"
    assert ch.certificate_view(h("active", "validation_timed_out"))["state"] == "error"
    assert ch.certificate_view(h("blocked", "active", ("CNAME absent",)))["errors"] == ["CNAME absent"]


def test_parse_errors_and_dates() -> None:
    parsed = cf._parse(result("www.a.fr", verification_errors=["custom hostname does not CNAME to this zone."],
                              ssl_extra={"validation_errors": [{"message": "caa error"}]}))
    assert parsed.errors == ("custom hostname does not CNAME to this zone.", "caa error")
    assert parsed.created_at == datetime(2026, 12, 10, 10, 0, tzinfo=UTC)


# --- nettoyage --------------------------------------------------------------------------------------------------------


class Db:
    def __init__(self, domains: list[str | None]) -> None:
        self.rows = [{"id": f"b{i}", "custom_domain": d} for i, d in enumerate(domains)]

    def table(self, _: str) -> Db: return self
    def select(self, *_: Any) -> Db: return self
    def order(self, *_: Any) -> Db: return self
    def range(self, *_: Any) -> Db: return self

    async def execute(self) -> Any:
        return type("R", (), {"data": list(self.rows)})()


async def test_sweep_deletes_only_old_orphans() -> None:
    server = Cf()
    server.hostnames = [
        result("www.garde.fr", hid="keep", created="2026-01-01T00:00:00Z"),
        result("www.ancien.fr", hid="old", created="2026-01-01T00:00:00Z"),
        result("www.nouveau.fr", hid="young", created="2026-12-10T11:30:00Z"),  # moins d'une heure
    ]
    async with server.client() as http:
        assert await ch.sweep_orphans(Db(["www.garde.fr", None]), CloudflareSaas(http, "tok", ZONE), NOW) == 1
    assert {h["id"] for h in server.hostnames} == {"keep", "young"}


async def test_sweep_too_many_orphans_deletes_nothing() -> None:
    server = Cf()
    server.hostnames = [result(f"www.a{i}.fr", hid=f"x{i}", created="2026-01-01T00:00:00Z") for i in range(21)]
    async with server.client() as http:
        assert await ch.sweep_orphans(Db([]), CloudflareSaas(http, "tok", ZONE), NOW) == 0
    assert len(server.hostnames) == 21


async def test_sweep_unreadable_db_deletes_nothing() -> None:
    class Broken(Db):
        async def execute(self) -> Any:
            raise RuntimeError("base illisible")

    server = Cf()
    server.hostnames = [result("www.ancien.fr", created="2026-01-01T00:00:00Z")]
    async with server.client() as http:
        with pytest.raises(RuntimeError):
            await ch.sweep_orphans(Broken([]), CloudflareSaas(http, "tok", ZONE), NOW)
    assert len(server.hostnames) == 1


# --- routes -----------------------------------------------------------------------------------------------------------


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Cf:
    fake = Cf()
    client = fake.client()
    monkeypatch.setattr(main_module, "saas_client", lambda http, settings=None: CloudflareSaas(client, "tok", ZONE))
    return fake


def repo_with(domain: str | None, status: str = "TRIAL") -> FakeRepo:
    repo = FakeRepo(status=status)
    repo.businesses[BIZ_ID]["custom_domain"] = domain
    return repo


async def test_route_ensure_then_status(server: Cf) -> None:
    async with api(repo=repo_with("www.boulangerie.fr")) as (client, *_):
        resp = await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)
        assert resp.status_code == 200 and resp.json()["state"] == "pending"
        server.hostnames[0].update(status="active", ssl={"status": "active"})
        resp = await client.get("/businesses/dupont/domain/certificate")
        assert resp.json() == {"domain": "www.boulangerie.fr", "state": "active", "hostnameStatus": "active",
                               "sslStatus": "active", "errors": []}


async def test_route_refusals(server: Cf) -> None:
    async with api(repo=repo_with(None)) as (client, *_):
        assert (await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)).status_code == 409
    async with api(repo=repo_with("www.boulangerie.fr", status="CHURNED")) as (client, *_):
        assert (await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)).status_code == 409
    async with api(repo=repo_with("boulangerie.fr")) as (client, *_):  # pas la forme www : refusé
        assert (await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)).status_code == 409
    server.fail = [403]
    async with api(repo=repo_with("www.boulangerie.fr")) as (client, *_):
        resp = await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)
        assert resp.status_code == 502 and "tok" not in resp.text
    assert not server.hostnames


async def test_route_disabled_without_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VITRO_CLOUDFLARE_API_TOKEN", raising=False)
    get_settings.cache_clear()
    async with api(repo=repo_with("www.boulangerie.fr")) as (client, *_):
        assert (await client.get("/businesses/dupont/domain/certificate")).json()["state"] == "disabled"
        assert (await client.post("/businesses/dupont/domain/certificate", headers=HEADERS)).status_code == 503


async def test_route_delete_old_domain(server: Cf, monkeypatch: pytest.MonkeyPatch) -> None:
    in_use: set[str] = {"www.garde.fr"}

    async def domains(_: Any) -> set[str]:
        return in_use

    async def db() -> Any:
        return None

    monkeypatch.setattr(main_module, "domains_in_use", domains)
    monkeypatch.setattr("core.database.get_supabase", db)
    server.hostnames = [result("www.ancien.fr", hid="old"), result("www.garde.fr", hid="keep")]
    async with api() as (client, *_):
        resp = await client.delete("/domains/certificate", params={"hostname": "www.ancien.fr"}, headers=HEADERS)
        assert resp.json() == {"removed": True, "enabled": True}
        resp = await client.delete("/domains/certificate", params={"hostname": "www.garde.fr"}, headers=HEADERS)
        assert resp.status_code == 409
        resp = await client.delete("/domains/certificate", params={"hostname": "ancien.fr"}, headers=HEADERS)
        assert resp.status_code == 422
    assert [h["id"] for h in server.hostnames] == ["keep"]


def test_settings_zone_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_CLOUDFLARE_API_TOKEN", "tok")
    monkeypatch.setenv("VITRO_CLOUDFLARE_ZONE_ID", ZONE.upper())
    get_settings.cache_clear()
    assert get_settings().custom_hostnames_enabled and get_settings().cloudflare_zone_id == ZONE
    monkeypatch.setenv("VITRO_CLOUDFLARE_ZONE_ID", "pas-une-zone")
    get_settings.cache_clear()
    with pytest.raises(ValueError):
        get_settings()
    get_settings.cache_clear()


# --- garde-fous du ménage (relecture) ---------------------------------------------------------------------------------


async def test_sweep_keeps_legacy_apex_rows_and_foreign_names() -> None:
    server = Cf()
    old = "2026-01-01T00:00:00Z"
    server.hostnames = [
        result("www.martin.fr", hid="apex-row", created=old),  # ancienne ligne enregistrée « martin.fr »
        result("boutique.client.fr", hid="manual", created=old),  # pas de la forme www.<domaine> : jamais touché
        result("www.vitrino.test", hid="ours", created=old),  # notre propre domaine
        result("www.demo.vitrino.test", hid="ours-sub", created=old),
        result("www.ancien.fr", hid="orphan", created="2026-01-01T00:00:00"),  # date sans fuseau : UTC
    ]
    async with server.client() as http:
        deleted = await ch.sweep_orphans(Db(["martin.fr"]), CloudflareSaas(http, "tok", ZONE), NOW, reserved=("vitrino.test",))
    assert deleted == 1
    assert {h["id"] for h in server.hostnames} == {"apex-row", "manual", "ours", "ours-sub"}


async def test_domains_in_use_covers_both_forms() -> None:
    assert {"martin.fr", "www.martin.fr", "www.dupont.fr", "dupont.fr"} <= await ch.domains_in_use(Db(["martin.fr", "www.dupont.fr"]))


async def test_ensure_recovers_when_creation_answer_is_lost() -> None:
    """Création faite chez Cloudflare mais réponse perdue (timeout) : on retrouve le nom au lieu d'échouer."""
    server = Cf()

    class Lossy(CloudflareSaas):
        async def create(self, hostname: str) -> CustomHostname:
            server.hostnames.append(result(hostname, hid="made"))
            raise CloudflareError("Cloudflare injoignable : ReadTimeout")

    async with server.client() as http:
        found = await Lossy(http, "tok", ZONE).ensure("www.boulangerie.fr")
    assert found.id == "made"
