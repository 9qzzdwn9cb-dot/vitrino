"""Configuration : nom de variable du domaine des démos (nouveau et ancien)."""

from __future__ import annotations

import pytest

from core.config import Settings


def make(monkeypatch: pytest.MonkeyPatch, **env: str) -> Settings:
    for name in ("VITRO_PREVIEW_BASE_DOMAIN", "VITRO_ROOT_DOMAIN", "VITRO_MARKETING_DOMAIN", "VITRO_BRAND_NAME"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return Settings(_env_file=None)  # type: ignore[call-arg]


def test_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    s = make(monkeypatch)
    assert s.preview_base_domain == "vitrino.test" and s.brand_name == "Vitrino"
    assert s.demo_url("a-b") == "https://a-b.vitrino.test"
    assert s.effective_marketing_domain == "vitrino.test"


def test_legacy_root_domain_still_read(monkeypatch: pytest.MonkeyPatch) -> None:
    s = make(monkeypatch, VITRO_ROOT_DOMAIN="vitro.test")
    assert s.preview_base_domain == "vitro.test" and s.demo_url("x") == "https://x.vitro.test"


def test_new_name_takes_priority(monkeypatch: pytest.MonkeyPatch) -> None:
    s = make(monkeypatch, VITRO_ROOT_DOMAIN="vitro.test", VITRO_PREVIEW_BASE_DOMAIN="demo.example")
    assert s.preview_base_domain == "demo.example"


def test_marketing_domain_and_brand(monkeypatch: pytest.MonkeyPatch) -> None:
    s = make(monkeypatch, VITRO_MARKETING_DOMAIN="exemple.fr", VITRO_BRAND_NAME="Mon Agence")
    assert s.effective_marketing_domain == "exemple.fr" and s.brand_token == "MonAgence"
