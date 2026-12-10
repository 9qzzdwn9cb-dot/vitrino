"""Étape 42 : redirections 301 de l'ancien site (normalisation, destinations, schéma, collecte, Copywriter,
Concierge, script). Aucun appel externe."""

from __future__ import annotations

import copy
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

import scripts.add_redirects as add_redirects
from agents.concierge import apply_content_edit, apply_layout, apply_stored_operations
from agents.copywriter import assemble_site_config, keep_existing_layout
from agents.site_media import build_material, collect_old_pages, fetch_sitemap_urls
from core.redirects import build_redirects, normalize_old_path, parse_sitemap_locs, redirect_target
from integrations.website import ParsedPage, LinkRef, WebFetcher
from schemas.raw_business import SiteMaterial
from schemas.site_config import SiteConfig
from tests.test_concierge import BIZ_ID, FakeRepo, make_config
from tests.test_concierge_layout import CAT, GAL, HDR, HERO, PRA, TES, v2_config
from tests.test_copywriter import _draft, _material, make_raw
from tests.test_site_media import BIZ, FakeStore, VisionLlm, resolver


# --- normalisation -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(("value", "expected"), [
    ("https://www.Exemple.fr/Nos-Tarifs/?utm=1#x", "/nos-tarifs"),
    ("/Carte/", "/carte"),
    ("/caf%C3%A9/Menu", "/café/menu"),
    ("/a/b.html", "/a/b.html"),
    ("/", None), ("", None), ("https://exemple.fr", None), ("https://exemple.fr/?p=3", None),
    ("tarifs", None), ("/a%2fb", "/a/b"), ("/a%3Fb", None), ("/a%2520b", None), ("/a b", None),
    ("/a%00b", None), ("/" + "x" * 600, None),
    ("/mentions-legales", None), ("/devis", None), ("/devis/merci", None), ("/contact.vcf", None),
    ("/styles", None), ("/api", None), ("/api/x", None), ("/_next/static/a.js", None),
    ("/styles/x", "/styles/x"), ("/devisx", "/devisx"),
])
def test_normalize_old_path(value: str, expected: str | None) -> None:
    assert normalize_old_path(value) == expected


@pytest.mark.parametrize(("path", "title", "target"), [
    ("/nos-tarifs", None, "/#services"), ("/la-carte", None, "/#services"), ("/soins", None, "/#services"),
    ("/page1", "Notre Menu du jour", "/#services"), ("/coupes-femme", None, "/#services"),
    ("/acces", None, "/#infos"), ("/nous-contacter", None, "/#infos"), ("/p", "Horaires & adresse", "/#infos"),
    ("/galerie", None, "/#photos"), ("/realisations", None, "/#photos"), ("/p", "Réalisations", "/#photos"),
    ("/avis-clients", None, "/#avis"), ("/livre-d-or", None, "/#avis"), ("/temoignages", None, "/#avis"),
    ("/faq", None, "/#faq"), ("/questions-frequentes", None, "/#faq"),
    ("/demande-de-devis", None, "/#devis"),
    ("/mentions-legales-old", None, "/mentions-legales"), ("/legal", None, "/mentions-legales"),
    ("/qui-sommes-nous", None, "/"), ("/planity", None, "/"), ("/menuiserie", None, "/"),
    ("/page", "Évènements à venir", "/#infos"),
])
def test_redirect_target(path: str, title: str | None, target: str) -> None:
    assert redirect_target(path, title) == target


def test_path_wins_over_title() -> None:
    assert redirect_target("/galerie", "Tarifs") == "/#photos"


# --- build_redirects -----------------------------------------------------------------------------------------------

ALL = ["hero", "catalog", "gallery", "practical_info"]


def test_build_redirects_filters_host_dedupes_and_checks_sections() -> None:
    pages = [
        ("https://www.exemple.fr/Tarifs/", None), ("https://exemple.fr/tarifs", "x"),
        ("https://autre.fr/galerie", None), ("/avis", None), ("https://exemple.fr/", None),
        ("/galerie", None), ("/contact", None), ("/mentions-legales", None),
    ]
    out = build_redirects(pages, ALL, "https://exemple.fr/")
    assert out == {"/tarifs": "/#services", "/avis": "/", "/galerie": "/#photos", "/contact": "/#infos"}


def test_build_redirects_no_gallery_falls_back_to_home() -> None:
    assert build_redirects([("/galerie", None)], ["hero", "catalog"], "exemple.fr") == {"/galerie": "/"}


def test_build_redirects_url_without_known_host_is_ignored_and_cap() -> None:
    assert build_redirects([("https://exemple.fr/a", None)], ALL, None) == {}
    many = [(f"/page-{i}", None) for i in range(250)]
    assert len(build_redirects(many, ALL, "exemple.fr")) == 200


# --- schéma --------------------------------------------------------------------------------------------------------


def cfg_with(redirects: Any) -> dict[str, Any]:
    return {**make_config(), "redirects": redirects}


def test_schema_accepts_and_serialises_redirects() -> None:
    config = SiteConfig.model_validate(cfg_with({"/tarifs": "/#services", "/old": "/", "/cgv": "/mentions-legales"}))
    assert config.model_dump(mode="json")["redirects"]["/tarifs"] == "/#services"
    assert SiteConfig.model_validate(make_config()).redirects is None


@pytest.mark.parametrize("bad", [
    {"/Tarifs": "/"}, {"/tarifs/": "/"}, {"tarifs": "/"}, {"/a b": "/"}, {"/a?b": "/"}, {"/a#b": "/"}, {"/a%20b": "/"},
    {"/": "/"}, {"/mentions-legales": "/"}, {"/devis": "/"}, {"/devis/x": "/"}, {"/contact.vcf": "/"},
    {"/styles": "/"}, {"/api": "/"}, {"/api/x": "/"}, {"/_next/x": "/"}, {"/" + "a" * 512: "/"},
    {"/a": "https://evil.fr"}, {"/a": "//evil.fr"}, {"/a": "/autre"}, {"/a": "/#inconnu"}, {"/a": "#services"},
    {"/a": "/mentions-legales/"}, {"/a\x00": "/"}, {"/a\tb": "/"},
])
def test_schema_rejects_invalid_redirects(bad: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_with(bad))


def test_schema_caps_at_200() -> None:
    SiteConfig.model_validate(cfg_with({f"/p{i}": "/" for i in range(200)}))
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_with({f"/p{i}": "/" for i in range(201)}))


# --- sitemap & collecte --------------------------------------------------------------------------------------------

SITEMAP = (
    '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    "<url><loc>https://exemple.fr/tarifs</loc></url><url><loc> https://exemple.fr/galerie </loc></url>"
    "<url><loc>https://autre.fr/x</loc></url></urlset>"
)


def test_parse_sitemap_locs_and_refusals() -> None:
    assert parse_sitemap_locs(SITEMAP.encode())[:2] == ["https://exemple.fr/tarifs", "https://exemple.fr/galerie"]
    assert parse_sitemap_locs(b"<!DOCTYPE x [<!ENTITY a 'b'>]><urlset><url><loc>https://e.fr/a</loc></url></urlset>") == []
    assert parse_sitemap_locs(b"<sitemapindex><sitemap><loc>https://e.fr/s.xml</loc></sitemap></sitemapindex>") == []
    assert parse_sitemap_locs(b"pas du xml") == []
    assert parse_sitemap_locs(b"<urlset>" + b"x" * 2_000_000) == []


def page(url: str, *links: tuple[str, str]) -> ParsedPage:
    return ParsedPage(url=url, text="t", links=[LinkRef(url=u, text=t) for u, t in links])


def test_collect_old_pages_titles_hosts_and_filters() -> None:
    home = page("https://exemple.fr/", ("https://exemple.fr/Tarifs/", "Nos tarifs"), ("https://autre.fr/x", "Ailleurs"),
                ("https://www.exemple.fr/logo.png", ""), ("https://exemple.fr/mentions-legales", "Mentions"),
                ("https://exemple.fr/contact", ""))
    out = collect_old_pages([home], "exemple.fr", ["https://exemple.fr/galerie", "https://autre.fr/z"])
    assert [(p.path, p.title) for p in out] == [("/tarifs", "Nos tarifs"), ("/contact", None), ("/galerie", None)]


class FakeFetcher:
    def __init__(self, result: bytes | Exception) -> None:
        self.result, self.urls = result, []

    async def get(self, url: str, kind: str) -> Any:
        self.urls.append((url, kind))
        if isinstance(self.result, Exception):
            raise self.result
        return type("F", (), {"content": self.result})()


async def test_fetch_sitemap_single_request_and_silent_failure() -> None:
    from integrations.website import WebFetchError

    errors: list[str] = []
    ok = FakeFetcher(SITEMAP.encode())
    assert len(await fetch_sitemap_urls(ok, "https://exemple.fr/accueil", errors)) == 3  # type: ignore[arg-type]
    assert ok.urls == [("https://exemple.fr/sitemap.xml", "sitemap")] and errors == []
    bad = FakeFetcher(WebFetchError("Délai dépassé"))
    assert await fetch_sitemap_urls(bad, "https://exemple.fr/", errors) == []  # type: ignore[arg-type]
    assert errors and "Sitemap" in errors[0]
    missing = FakeFetcher(WebFetchError("HTTP 404 pour x"))
    before = len(errors)
    assert await fetch_sitemap_urls(missing, "https://exemple.fr/", errors) == []  # type: ignore[arg-type]
    assert len(errors) == before


async def test_build_material_records_old_pages_from_links_and_sitemap() -> None:
    home = '<html><body><a href="/tarifs">Nos tarifs</a><a href="https://autre.fr/z">x</a><p>Bonjour</p></body></html>'

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/sitemap.xml":
            return httpx.Response(200, text=SITEMAP, headers={"content-type": "application/xml"})
        if path == "/":
            return httpx.Response(200, text=home, headers={"content-type": "text/html"})
        return httpx.Response(404)

    material, _ = await build_material(
        make_raw(photos=[]), "https://exemple.fr/", BIZ, llm=VisionLlm(), store=FakeStore(),
        http=httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=False), resolver=resolver)
    paths = {p.path: p.title for p in material.old_pages}
    assert paths["/tarifs"] == "Nos tarifs" and "/galerie" in paths and "/x" not in paths
    assert not any("exemple.fr" in p for p in paths)


def test_site_material_old_pages_default_and_cap() -> None:
    assert SiteMaterial(extracted_at="2026-11-21T10:00:00Z").old_pages == []
    with pytest.raises(ValidationError):
        SiteMaterial(extracted_at="x", old_pages=[{"path": f"/p{i}"} for i in range(301)])  # type: ignore[arg-type]


# --- Copywriter ----------------------------------------------------------------------------------------------------


def old_material() -> SiteMaterial:
    return _material(source_url="https://www.exemple.fr/", old_pages=[
        {"path": "/tarifs", "title": None}, {"path": "/galerie", "title": None}, {"path": "/avis", "title": "Avis"},
        {"path": "/qui-sommes-nous", "title": None},
    ])


def test_assemble_adds_redirects_only_to_existing_sections() -> None:
    cfg = assemble_site_config(make_raw(material=old_material()), _draft())
    config = SiteConfig.model_validate(cfg)
    types = {s.type for s in config.sections or []}
    assert config.redirects is not None
    assert config.redirects["/tarifs"] == "/#services" and config.redirects["/qui-sommes-nous"] == "/"
    assert config.redirects["/galerie"] == ("/#photos" if "gallery" in types else "/")
    assert config.redirects["/avis"] == ("/#avis" if "testimonials" in types else "/")


def test_assemble_without_old_pages_has_no_redirects() -> None:
    assert "redirects" not in assemble_site_config(make_raw(material=_material()), _draft())
    assert "redirects" not in assemble_site_config(make_raw(), _draft())


def test_regeneration_keeps_existing_redirects() -> None:
    new = SiteConfig.model_validate(assemble_site_config(make_raw(material=old_material()), _draft()))
    previous = {"redirects": {"/vieux": "/#faq"}}
    assert keep_existing_layout(new, previous).redirects == {"/vieux": "/#faq"}
    v2 = v2_config()
    v2["redirects"] = {"/vieux": "/"}
    assert keep_existing_layout(new, v2).redirects == {"/vieux": "/"}
    assert keep_existing_layout(new, None).redirects == new.redirects


# --- Concierge -----------------------------------------------------------------------------------------------------

REDIR = {"/tarifs": "/#services", "/vieux": "/"}


def test_concierge_operations_keep_redirects() -> None:
    from tests.test_concierge import build

    base = make_config()
    base["redirects"] = copy.deepcopy(REDIR)
    built = build({"op": "SET_HEADLINE", "value": "Nouveau titre"}, config=base)
    assert not built.fixable_errors and not built.rejected
    out = apply_stored_operations(base, built.operations, built.photos).model_dump(mode="json")
    assert out["hero"]["headline"] == "Nouveau titre" and out["redirects"] == REDIR


async def test_concierge_layout_and_content_edit_keep_redirects() -> None:
    repo = FakeRepo()
    config = v2_config()
    config["redirects"] = copy.deepcopy(REDIR)
    repo.businesses[BIZ_ID]["site_config"] = config

    async def noop(slug: str, domain: str | None) -> bool:
        return True

    business = await repo.get_business_by_id(BIZ_ID)
    assert business is not None
    await apply_layout(repo, business, "clinical-calm", None, [HDR, HERO, CAT, GAL, TES, PRA], admin="t",
                       revalidate=noop)
    assert repo.businesses[BIZ_ID]["site_config"]["redirects"] == REDIR

    def mutate(cfg: dict[str, Any]) -> None:
        cfg["hero"]["headline"] = "Autre titre"

    await apply_content_edit(repo, business, mutate, note="n", admin="t", revalidate=noop)
    assert repo.businesses[BIZ_ID]["site_config"]["redirects"] == REDIR


# --- script --------------------------------------------------------------------------------------------------------


def business(site_config: dict[str, Any], raw_data: dict[str, Any] | None) -> dict[str, Any]:
    return {"id": BIZ_ID, "slug": "dupont", "status": "TRIAL", "custom_domain": None,
            "site_config": site_config, "raw_data": raw_data}


def test_script_plans_from_old_pages_then_from_source_url() -> None:
    raw = {"website": "https://exemple.fr/", "material": {"source_url": "https://exemple.fr/",
           "old_pages": [{"path": "/tarifs", "title": None}, {"path": "/galerie", "title": None}]}}
    plan = add_redirects.plan_redirects(business(v2_config(), raw))
    assert plan == {"/tarifs": "/#services", "/galerie": "/#photos"}
    old = {"website": "https://exemple.fr/", "material": {"source_url": "https://exemple.fr/la-carte"}}
    assert add_redirects.plan_redirects(business(v2_config(), old)) == {"/la-carte": "/#services"}
    assert add_redirects.plan_redirects(business(v2_config(), {"website": "https://exemple.fr/"})) == {}
    assert add_redirects.plan_redirects(business(v2_config(), None)) == {}


def test_script_never_overwrites_existing_redirects_and_works_on_v1() -> None:
    raw = {"material": {"source_url": "https://exemple.fr/", "old_pages": [{"path": "/tarifs", "title": None}]}}
    existing = {**make_config(), "redirects": {"/a": "/"}}
    assert add_redirects.plan_redirects(business(existing, raw)) == {}
    assert add_redirects.plan_redirects(business(make_config(), raw)) == {"/tarifs": "/#services"}


async def test_script_write_one_is_locked_validated_versioned_and_revalidated(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    async def fake_revalidate(slug: str, domain: str | None) -> bool:
        calls.append(slug)
        return True

    monkeypatch.setattr(add_redirects, "revalidate_site", fake_revalidate)
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = v2_config()
    repo.businesses[BIZ_ID]["raw_data"] = {"material": {"source_url": "https://exemple.fr/",
                                                         "old_pages": [{"path": "/tarifs", "title": None}]}}
    assert await add_redirects.write_one(repo, repo.businesses[BIZ_ID]) is True
    assert repo.businesses[BIZ_ID]["site_config"]["redirects"] == {"/tarifs": "/#services"}
    assert [v["source"] for v in repo.versions.values()] == ["EDIT"] and calls == ["dupont"]
    # deuxième passage : déjà pourvu, rien n'est réécrit
    assert await add_redirects.write_one(repo, repo.businesses[BIZ_ID]) is False
    assert len(repo.versions) == 1 and calls == ["dupont"]


# --- parité zod / corrections --------------------------------------------------------------------------------------

JS_SPACES = ["﻿", " ", " ", *(chr(c) for c in range(0x2000, 0x200B)), " ", " ", " ",
             " ", "　", " ", "\t", "\n", "\v", "\f", "\r"]


@pytest.mark.parametrize("space", JS_SPACES)
def test_source_rejects_every_javascript_space(space: str) -> None:
    from schemas.site_config import is_valid_redirect_source

    assert not is_valid_redirect_source(f"/a{space}b")
    assert not is_valid_redirect_source(f"/ab{space}")
    assert normalize_old_path(f"/a{space}b") is None


def test_source_length_is_counted_in_utf16_units() -> None:
    from schemas.site_config import is_valid_redirect_source

    assert is_valid_redirect_source("/" + "a" * 511) and not is_valid_redirect_source("/" + "a" * 512)
    assert is_valid_redirect_source("/" + "\U0001F600" * 255)  # 1 + 510 unités = 511
    assert is_valid_redirect_source("/" + "\U0001F600" * 255 + "a")  # 512 unités
    assert not is_valid_redirect_source("/" + "\U0001F600" * 256)  # 513 unités (256 caractères Python)
    assert not is_valid_redirect_source("/")


def test_normalize_nfc_and_invalid_utf8() -> None:
    assert normalize_old_path("/cafe%CC%81") == "/café"  # e + accent combinant -> é
    assert normalize_old_path("/café") == "/café"
    assert normalize_old_path("/a%FFb") is None and normalize_old_path("/a%C3") is None


@pytest.mark.parametrize(("path", "title", "target"), [
    ("/plan-du-site", None, "/"), ("/plan du site", None, "/"), ("/sitemap", None, "/"),
    ("/p", "Plan du site", "/"), ("/carte-cadeau", None, "/"), ("/cartes-cadeaux", None, "/"),
    ("/p", "Carte cadeau", "/"), ("/plan-d-acces", None, "/#infos"), ("/la-carte", None, "/#services"),
    ("/mentions-legal", None, "/mentions-legales"), ("/legal", None, "/mentions-legales"),
    ("/illegal-stuff", None, "/"), ("/paralegal", None, "/"), ("/legalisation", None, "/"),
])
def test_redirect_target_false_positives(path: str, title: str | None, target: str) -> None:
    assert redirect_target(path, title) == target


def test_single_sitemap_limit_definition() -> None:
    import core.redirects as r
    import integrations.website as w

    assert r.MAX_SITEMAP_BYTES is w.MAX_SITEMAP_BYTES
