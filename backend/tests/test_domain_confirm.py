"""Étape 70 : confirmation du branchement d'un domaine (POST/DELETE /businesses/{slug}/domain/confirm)."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

import main as main_module
from core import domains
from core.domains import DnsLookupError
from tests.test_concierge import BIZ_ID, FakeRepo, api, configure_secret  # noqa: F401

ADMIN = {"X-Vitro-Admin": "alex@vitro.test"}
DOMAIN = "www.dupont.fr"


class DomainRepo(FakeRepo):
    async def set_domain_confirmed(self, business_id: str, domain: str, when: str | None) -> bool:
        biz = self.businesses[business_id]
        if biz.get("custom_domain") != domain:
            return False
        biz["custom_domain_confirmed_at"] = when
        return True


def repo_with(domain: str | None = DOMAIN, status: str = "TRIAL") -> DomainRepo:
    repo = DomainRepo(status=status)
    repo.businesses[BIZ_ID]["custom_domain"] = domain
    repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] = None
    return repo


class Fakes:
    def __init__(self) -> None:
        self.dns_status = "CONNECTED"
        self.dns_error = False
        self.https_reason: str | None = None
        self.dns_calls = 0
        self.https_calls: list[str] = []
        self.on_https: Any = None


@pytest.fixture
def fakes(monkeypatch: pytest.MonkeyPatch) -> Fakes:
    f = Fakes()

    async def fake_inspect(apex: str, target: str | None) -> dict[str, Any]:
        f.dns_calls += 1
        if f.dns_error:
            raise DnsLookupError("down")
        return {"domain": apex, "status": f.dns_status}

    async def fake_https(domain: str) -> str | None:
        f.https_calls.append(domain)
        if f.on_https:
            f.on_https()
        return f.https_reason

    monkeypatch.setattr(main_module, "inspect_domain", fake_inspect)
    monkeypatch.setattr(main_module, "check_https", fake_https)
    return f


async def confirm(client: Any, slug: str = "dupont") -> Any:
    return await client.post(f"/businesses/{slug}/domain/confirm", headers=ADMIN)


async def test_requires_token() -> None:
    async with api(repo=repo_with()) as (client, *_):
        for method in (client.post, client.delete):
            resp = await method("/businesses/dupont/domain/confirm", headers={"Authorization": "Bearer faux"})
            assert resp.status_code == 401


async def test_unknown_business_404(fakes: Fakes) -> None:
    async with api(repo=repo_with()) as (client, *_):
        assert (await confirm(client, "inconnu")).status_code == 404
        assert (await client.delete("/businesses/inconnu/domain/confirm", headers=ADMIN)).status_code == 404
    assert fakes.dns_calls == 0


async def test_no_domain_409(fakes: Fakes) -> None:
    async with api(repo=repo_with(None)) as (client, *_):
        resp = await confirm(client)
        assert resp.status_code == 409 and "Aucun domaine enregistré" in resp.json()["detail"]
    assert fakes.dns_calls == 0


async def test_wrong_status_409(fakes: Fakes) -> None:
    async with api(repo=repo_with(status="GENERATED")) as (client, *_):
        assert (await confirm(client)).status_code == 409
    assert fakes.dns_calls == 0


async def test_dns_not_connected_409(fakes: Fakes) -> None:
    fakes.dns_status = "PENDING"
    async with api(repo=repo_with()) as (client, repo, *_):
        resp = await confirm(client)
        assert resp.status_code == 409 and "pas encore branché" in resp.json()["detail"]
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is None
    assert fakes.https_calls == []


async def test_dns_lookup_error_502_and_slot_released(fakes: Fakes) -> None:
    fakes.dns_error = True
    async with api(repo=repo_with()) as (client, *_):
        assert (await confirm(client)).status_code == 502
        fakes.dns_error = False
        assert (await confirm(client)).status_code == 200  # créneau libéré


async def test_https_failure_409(fakes: Fakes) -> None:
    fakes.https_reason = "certificat non valide ou absent"
    async with api(repo=repo_with()) as (client, repo, *_):
        resp = await confirm(client)
        assert resp.status_code == 409
        assert f"HTTPS sur {DOMAIN}" in resp.json()["detail"] and "certificat" in resp.json()["detail"]
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is None
    assert fakes.https_calls == [DOMAIN]


async def test_success_then_delete(fakes: Fakes) -> None:
    calls: list[tuple[str, str | None]] = []
    async with api(repo=repo_with(), revalidated=calls) as (client, repo, *_):
        resp = await confirm(client)
        assert resp.status_code == 200
        body = resp.json()
        assert body["customDomain"] == DOMAIN and body["revalidated"] is True
        assert body["confirmedAt"].endswith("Z")
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is not None
        resp = await client.delete("/businesses/dupont/domain/confirm", headers=ADMIN)
        assert resp.status_code == 200 and resp.json() == {"confirmedAt": None, "revalidated": True}
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is None
        again = await client.delete("/businesses/dupont/domain/confirm", headers=ADMIN)  # idempotent
        assert again.status_code == 200
    assert calls == [("dupont", DOMAIN)] * 3


async def test_delete_without_domain_is_ok(fakes: Fakes) -> None:
    async with api(repo=repo_with(None)) as (client, *_):
        resp = await client.delete("/businesses/dupont/domain/confirm", headers=ADMIN)
        assert resp.status_code == 200 and resp.json()["confirmedAt"] is None


async def test_domain_changed_between_read_and_write_409(fakes: Fakes) -> None:
    repo = repo_with()

    def change() -> None:
        repo.businesses[BIZ_ID]["custom_domain"] = "www.autre.fr"

    fakes.on_https = change
    async with api(repo=repo) as (client, repo, *_):
        resp = await confirm(client)
        assert resp.status_code == 409 and "changé" in resp.json()["detail"]
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is None


async def test_revalidation_failure_is_a_warning_only(fakes: Fakes) -> None:
    async with api(repo=repo_with()) as (client, repo, *_):
        async def boom(slug: str, domain: str | None) -> bool:
            raise RuntimeError("site down")

        main_service = client._transport.app.state.concierge  # type: ignore[attr-defined]
        main_service._revalidate = boom
        resp = await confirm(client)
        assert resp.status_code == 200 and resp.json()["revalidated"] is False
        assert repo.businesses[BIZ_ID]["custom_domain_confirmed_at"] is not None


async def test_cooldown_30_seconds(fakes: Fakes) -> None:
    fakes.https_reason = "HTTP 503"
    async with api(repo=repo_with()) as (client, *_):
        assert (await confirm(client)).status_code == 409
        resp = await confirm(client)
        assert resp.status_code == 429 and resp.json()["detail"]["retryAfterSeconds"] >= 1
    assert fakes.https_calls == [DOMAIN]  # le domaine du client n'est pas martelé


# --- check_https (transport simulé : aucun appel réseau) -------------------------------------------------------


def _patch_client(monkeypatch: pytest.MonkeyPatch, handler: Any) -> list[httpx.Request]:
    seen: list[httpx.Request] = []
    real = httpx.AsyncClient

    def wrapped(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    def factory(**kw: Any) -> httpx.AsyncClient:
        return real(transport=httpx.MockTransport(wrapped), **kw)

    monkeypatch.setattr(domains.httpx, "AsyncClient", factory)
    return seen


@pytest.mark.parametrize(("code", "expected"), [(200, None), (301, None), (399, None), (404, "HTTP 404"), (503, "HTTP 503")])
async def test_check_https_status(monkeypatch: pytest.MonkeyPatch, code: int, expected: str | None) -> None:
    seen = _patch_client(monkeypatch, lambda r: httpx.Response(code))
    assert await domains.check_https("www.dupont.fr") == expected
    assert str(seen[0].url) == "https://www.dupont.fr/" and "authorization" not in seen[0].headers
    assert "cookie" not in seen[0].headers


async def test_check_https_certificate_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("[SSL: CERTIFICATE_VERIFY_FAILED] bad", request=request)

    _patch_client(monkeypatch, boom)
    assert await domains.check_https("www.dupont.fr") == "certificat non valide ou absent"


async def test_check_https_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("t", request=request)

    _patch_client(monkeypatch, slow)
    assert await domains.check_https("www.dupont.fr") == "délai dépassé"
