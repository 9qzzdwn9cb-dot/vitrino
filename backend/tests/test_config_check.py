"""Contrôle de configuration : config_issues, /health, /config/check."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest

import main
from core.config import Settings, config_issues, get_settings
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore

ENV_BASE = {
    "VITRO_SUPABASE_URL": "https://test.supabase.co",
    "VITRO_SUPABASE_SECRET_KEY": "sb_secret_test",
    "VITRO_GEMINI_API_KEY": "test",
}
VARS = ("VITRO_PREVIEW_BASE_DOMAIN", "VITRO_ROOT_DOMAIN", "VITRO_BRAND_NAME", "VITRO_REVALIDATE_SECRET",
        "VITRO_CUSTOM_DOMAIN_CNAME_TARGET")


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for name in VARS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def make_settings(monkeypatch: pytest.MonkeyPatch, **env: str) -> Settings:
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return Settings(_env_file=None)  # type: ignore[call-arg]


def patch_settings(monkeypatch: pytest.MonkeyPatch, **env: str) -> None:
    settings = make_settings(monkeypatch, **env)
    monkeypatch.setattr(main, "get_settings", lambda: settings)


def test_issues_all_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    issues = config_issues(make_settings(monkeypatch))
    assert len(issues) == 4
    assert any("VITRO_CUSTOM_DOMAIN_CNAME_TARGET" in i for i in issues)
    assert any("VITRO_PREVIEW_BASE_DOMAIN" in i for i in issues)
    assert any("VITRO_BRAND_NAME" in i for i in issues)
    assert any("VITRO_REVALIDATE_SECRET" in i for i in issues)


def test_issues_none_when_set(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = make_settings(
        monkeypatch,
        VITRO_PREVIEW_BASE_DOMAIN="demo.example.fr",
        VITRO_BRAND_NAME="Marque",
        VITRO_REVALIDATE_SECRET="s" * 32,
        VITRO_CUSTOM_DOMAIN_CNAME_TARGET="cname.exemple.fr",
    )
    assert config_issues(settings) == []


def test_legacy_root_domain_alias_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = make_settings(
        monkeypatch, VITRO_ROOT_DOMAIN="demo.example.fr", VITRO_BRAND_NAME="M", VITRO_REVALIDATE_SECRET="s",
        VITRO_CUSTOM_DOMAIN_CNAME_TARGET="cname.exemple.fr",
    )
    assert config_issues(settings) == []


REAL_CLIENT = httpx.AsyncClient  # capturé avant tout patch de httpx.AsyncClient


def client_for() -> httpx.AsyncClient:
    app = create_app(store=InMemoryJobStore())  # type: ignore[arg-type]
    return REAL_CLIENT(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_health_public_without_detail(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(monkeypatch)
    async with client_for() as client:
        resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "config": "incomplete"}


async def test_health_complete(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(
        monkeypatch, VITRO_PREVIEW_BASE_DOMAIN="d.fr", VITRO_BRAND_NAME="M", VITRO_REVALIDATE_SECRET="s" * 32,
        VITRO_CUSTOM_DOMAIN_CNAME_TARGET="cname.exemple.fr",
    )
    async with client_for() as client:
        resp = await client.get("/health")
    assert resp.json() == {"status": "ok", "config": "complete"}


async def test_check_requires_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_settings(monkeypatch, VITRO_DASHBOARD_API_SECRET=TEST_SECRET)
    async with client_for() as client:
        assert (await client.get("/config/check")).status_code == 401


def fake_site(monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def factory(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        def wrapped(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return handler(request)

        kwargs["transport"] = httpx.MockTransport(wrapped)
        return REAL_CLIENT(*args, **kwargs)

    monkeypatch.setattr(main.httpx, "AsyncClient", factory)
    return seen


def site_env(monkeypatch: pytest.MonkeyPatch, secret: str | None = "r" * 32) -> None:
    env = {"VITRO_DASHBOARD_API_SECRET": TEST_SECRET, "VITRO_SITE_TEMPLATE_URL": "http://site.test"}
    if secret:
        env["VITRO_REVALIDATE_SECRET"] = secret
    patch_settings(monkeypatch, **env)


async def test_check_with_site_issues(monkeypatch: pytest.MonkeyPatch) -> None:
    site_env(monkeypatch)
    async with client_for() as client:
        seen = fake_site(
            monkeypatch,
            lambda req: httpx.Response(
                200, json={"ok": True, "config": "incomplete", "issues": ["BRAND_SIRET manquant"]}
            ),
        )
        resp = await client.get("/config/check", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    body = resp.json()
    assert body["site"] == ["BRAND_SIRET manquant"]
    assert body["siteReachable"] is True
    assert any("VITRO_BRAND_NAME" in i for i in body["backend"])
    assert str(seen[0].url) == "http://site.test/api/sante"
    assert seen[0].headers["authorization"] == "Bearer " + "r" * 32


async def test_check_site_without_issues_field(monkeypatch: pytest.MonkeyPatch) -> None:
    site_env(monkeypatch)
    async with client_for() as client:
        fake_site(monkeypatch, lambda req: httpx.Response(200, json={"ok": True, "config": "incomplete"}))
        body = (await client.get("/config/check", headers=AUTH_HEADERS)).json()
    assert body["site"] is None
    assert body["siteReachable"] is True


async def test_check_site_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    site_env(monkeypatch)

    def boom(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refusé")

    async with client_for() as client:
        fake_site(monkeypatch, boom)
        body = (await client.get("/config/check", headers=AUTH_HEADERS)).json()
    assert body["site"] is None
    assert body["siteReachable"] is False


async def test_check_without_secret_skips_site(monkeypatch: pytest.MonkeyPatch) -> None:
    site_env(monkeypatch, secret=None)
    async with client_for() as client:
        seen = fake_site(monkeypatch, lambda req: httpx.Response(200, json={"ok": True}))
        body = (await client.get("/config/check", headers=AUTH_HEADERS)).json()
    assert seen == []
    assert body["site"] is None
    assert body["siteReachable"] is False
    assert any("VITRO_REVALIDATE_SECRET" in i for i in body["backend"])


async def test_check_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    site_env(monkeypatch)
    async with client_for() as client:
        seen = fake_site(monkeypatch, lambda req: httpx.Response(200, json={"ok": True, "issues": []}))
        await client.get("/config/check", headers=AUTH_HEADERS)
        await client.get("/config/check", headers=AUTH_HEADERS)
    assert len(seen) == 1
