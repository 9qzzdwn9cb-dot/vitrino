"""Étape 44 : sous-pages (``pages``), page /avis, module ``reviews_page``, affiche QR. Aucun appel externe."""

from __future__ import annotations

import copy
import re
from datetime import date
from typing import Any

import pytest
import segno
from pydantic import ValidationError

from agents.concierge import OP_NAMES, UnknownOpError, apply_stored_operations, parse_operation
from agents.copywriter import keep_existing_layout
from core.config import get_settings
from core.modules import ModuleChange, ModuleError, apply_module, describe_module, known_review_url
from core.reviews_poster import public_reviews_url, reviews_qr_svg
from schemas.site_config import (
    ReviewsPage,
    SiteConfig,
    build_google_review_url,
    check_google_review_url,
    is_valid_redirect_source,
)
from tests.test_concierge import BIZ_ID, api, build, configure_secret, make_config  # noqa: F401
from tests.test_concierge_layout import v2_config
from tests.test_modules import HEADERS, biz, repo_with

PLACE = "ChIJN1t_tDeuEmsRUsoyG83frY4"
URL = f"https://search.google.com/local/writereview?placeid={PLACE}"
PAGE = {"kind": "reviews", "slug": "avis", "title": "Votre avis compte", "intro": None, "googleReviewUrl": URL}
TODAY = date(2026, 11, 27)


def with_place(**over: Any) -> dict[str, Any]:
    return {**biz(google_place_id=PLACE), **over}


def change(enabled: bool, params: dict[str, Any] | None = None) -> ModuleChange:
    return ModuleChange(enabled=enabled, params=params)


def view(cfg: dict[str, Any], business: dict[str, Any]) -> Any:
    return describe_module("reviews_page", cfg, business, TODAY)


# --- URL Google ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("url", [
    URL, "https://g.page/r/CabcDEF-123/review", "https://g.page/r/CabcDEF-123", "https://g.page/r/CabcDEF-123/",
])
def test_google_review_url_accepts(url: str) -> None:
    assert check_google_review_url(url) == url


@pytest.mark.parametrize("url", [
    "http://search.google.com/local/writereview?placeid=abc",  # http
    "javascript:alert(1)", "data:text/html,x", "ftp://search.google.com/local/writereview?placeid=abc", "//g.page/r/a",
    "https://evil.com/local/writereview?placeid=abc", "https://google.com/local/writereview?placeid=abc",
    "https://www.google.com/local/writereview?placeid=abc",
    "https://search.google.com.evil.com/local/writereview?placeid=a",
    "https://evilsearch.google.com/local/writereview?placeid=abc", "https://g.page.evil.com/r/abc",
    "https://search.google.com@evil.com/local/writereview?placeid=abc",
    "https://user@search.google.com/local/writereview?placeid=abc",
    "https://search.google.com:8443/local/writereview?placeid=abc",
    "https://search.google.com/local/writereview?placeid=",  # placeid vide
    "https://search.google.com/local/writereview",  # sans placeid
    "https://search.google.com/local/writereview?placeid=abc&q=x",  # autre paramètre
    "https://search.google.com/local/writereview?placeid=a&placeid=b",
    "https://search.google.com/local/writereview?other=abc",
    "https://search.google.com/maps?placeid=abc", "https://search.google.com/local/writereview/?placeid=abc",
    "https://search.google.com/local/writereview?placeid=abc#x",
    "https://search.google.com/local/writereview?placeid=a b",
    "https://search.google.com/local/writereview?placeid=a\nb", "https://g.page/", "https://g.page/r/",
    "https://g.page/x/abc", "https://g.page/r/abc?x=1", "https://g.page/r/ab c", "https://g.page\\@evil.com/r/abc",
    "", " https://g.page/r/abc",
    "HTTPS://search.google.com/local/writereview?placeid=abc", "Https://g.page/r/abc",  # schéma non minuscule
    "https://g.page/r/abc?", "https://g.page/r/abc/review?",  # « ? » vide refusé
    "https://search.google.com/local/writereview?placeid=abc&", "https://search.google.com/local/writereview?placeid=abc?",
    "https://search.google.com/local/writereview?placeid=abc;x", "https://search.google.com/local/writereview?placeid=abc%20",
    "https://search.google.com/local/writereview?", "https://search.google.com/local/writereview?placeid=abc#",
    "https://g.page/r/abc#",
])
def test_google_review_url_rejects(url: str) -> None:
    with pytest.raises(ValueError):
        check_google_review_url(url)


def test_build_google_review_url_pure_and_encoded() -> None:
    assert build_google_review_url(PLACE) == URL
    assert build_google_review_url(f"  {PLACE} ") == URL
    assert build_google_review_url(None) is None and build_google_review_url("  ") is None
    assert build_google_review_url("a b/c&d=e") is None  # n'est pas un identifiant Google : pas de lien


# --- schéma --------------------------------------------------------------------------------------------------------


def cfg_pages(pages: Any) -> dict[str, Any]:
    return {**make_config(), "pages": pages}


def test_pages_schema_roundtrip_camel_case_and_default_none() -> None:
    assert SiteConfig.model_validate(make_config()).pages is None
    config = SiteConfig.model_validate(cfg_pages([PAGE]))
    assert isinstance(config.pages[0], ReviewsPage)  # type: ignore[index]
    assert config.model_dump(mode="json")["pages"] == [PAGE]


@pytest.mark.parametrize("pages", [
    [{**PAGE, "slug": "autre"}], [{**PAGE, "kind": "galerie"}], [{**PAGE, "title": ""}], [{**PAGE, "title": "x" * 61}],
    [{**PAGE, "intro": "x" * 301}], [{**PAGE, "intro": ""}], [{**PAGE, "googleReviewUrl": "http://g.page/r/a"}],
    [{**PAGE, "extra": 1}], [{**PAGE, "satisfaction": "content"}], [{k: v for k, v in PAGE.items() if k != "title"}],
    [PAGE, PAGE],  # une seule page par slug
    [PAGE] * 6,
])
def test_pages_schema_rejects(pages: Any) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_pages(pages))


def test_avis_stays_a_valid_redirect_source() -> None:
    """Un ancien site peut avoir une page /avis : sa redirection 301 reste permise (le proxy donne la priorité à la
    page /avis quand elle est activée)."""
    assert is_valid_redirect_source("/avis") and is_valid_redirect_source("/avis-clients")
    assert SiteConfig.model_validate({**make_config(), "redirects": {"/avis": "/"}}).redirects == {"/avis": "/"}


def test_no_satisfaction_filter_field_on_reviews_page() -> None:
    """Règle Google : la page invite tous les clients de la même façon (aucun champ de tri par satisfaction)."""
    assert set(ReviewsPage.model_fields) == {"kind", "slug", "title", "intro", "google_review_url"}
    assert "JAMAIS" in (ReviewsPage.__doc__ or "")


# --- module : statuts ----------------------------------------------------------------------------------------------


def test_status_without_page() -> None:
    v = view(v2_config(), with_place())
    assert (v.enabled, v.status, v.settable) == (False, "off", True)
    assert v.params == {"title": None, "intro": None, "googleReviewUrl": None, "knownUrl": URL}
    v = view(v2_config(), biz())  # aucune fiche Google
    assert (v.enabled, v.status) == (False, "unavailable") and v.params["knownUrl"] is None


def test_status_by_business_state_and_plan() -> None:
    cfg = {**v2_config(), "pages": [PAGE]}
    for status in ("SCRAPED", "GENERATED", "READY_TO_SEND"):  # démo : aperçu
        v = view(cfg, with_place(status=status))
        assert (v.enabled, v.status) == (True, "active") and "aperçu" in v.message
    v = view(cfg, with_place(status="TRIAL"))
    assert v.status == "active" and "aperçu" not in v.message
    assert view(cfg, with_place(status="ACTIVE", plan="PREMIUM")).status == "active"
    assert view(cfg, with_place(status="PAST_DUE", plan="PREMIUM")).status == "active"
    for plan in ("ESSENTIEL", None):
        v = view(cfg, with_place(status="ACTIVE", plan=plan))
        assert (v.enabled, v.status) == (True, "hidden_by_plan")
    assert view(cfg, with_place(status="PAST_DUE", plan=None)).status == "hidden_by_plan"


def test_status_trial_hibernation() -> None:
    cfg = {**v2_config(), "pages": [PAGE]}

    def status(started: str) -> Any:
        return view(cfg, with_place(status="TRIAL", status_changed_at=started))

    assert status("2026-11-19T10:00:00+00:00").status == "hidden_by_plan"
    assert "en veille" in status("2026-11-19T10:00:00+00:00").message
    assert status("2026-11-20T10:00:00+00:00").status == "active"


def test_known_review_url_is_rebuilt_from_raw_data() -> None:
    assert known_review_url(with_place()) == URL
    assert known_review_url(biz()) is None


# --- module : écriture ---------------------------------------------------------------------------------------------


def valid(cfg: dict[str, Any]) -> dict[str, Any]:
    return SiteConfig.model_validate(cfg).model_dump(mode="json")


def test_enable_uses_known_url_and_default_title() -> None:
    cfg = v2_config()
    new = apply_module(cfg, with_place(), "reviews_page", change(True))
    assert new["pages"] == [PAGE] and "pages" not in cfg  # entrée non modifiée
    assert valid(new)["pages"] == [PAGE]


def test_enable_with_params_and_url_provided() -> None:
    params = {"title": "Dites-nous tout", "intro": "Merci de votre visite.",
              "googleReviewUrl": "https://g.page/r/Cabc/review"}
    new = apply_module(v2_config(), biz(), "reviews_page", change(True, params))  # sans fiche Google : lien fourni
    assert new["pages"][0]["title"] == "Dites-nous tout"
    assert new["pages"][0]["googleReviewUrl"].startswith("https://g.page/")
    assert valid(new)["pages"][0]["intro"] == "Merci de votre visite."


def test_enable_without_any_url_refused() -> None:
    with pytest.raises(ModuleError) as exc:
        apply_module(v2_config(), biz(), "reviews_page", change(True))
    assert exc.value.status_code == 422 and "lien d'avis" in str(exc.value)


@pytest.mark.parametrize("params", [
    {"googleReviewUrl": "http://g.page/r/a"}, {"googleReviewUrl": "https://evil.com/r/a"},
    {"googleReviewUrl": "javascript:alert(1)"},
    {"googleReviewUrl": "https://search.google.com/local/writereview?placeid="},
    {"title": ""}, {"title": "x" * 61}, {"intro": "x" * 301}, {"intro": ""}, {"inconnu": 1},
    {"satisfaction": "content"},
])
def test_enable_invalid_params(params: dict[str, Any]) -> None:
    with pytest.raises(ModuleError) as exc:
        apply_module(v2_config(), with_place(), "reviews_page", change(True, params))
    assert exc.value.status_code == 422


def test_reconfigure_keeps_other_fields_and_intro_can_be_cleared() -> None:
    on = apply_module(v2_config(), with_place(), "reviews_page", change(True, {"title": "Titre A", "intro": "Intro A"}))
    on2 = apply_module(on, with_place(), "reviews_page", change(True, {"title": "Titre B"}))
    assert (on2["pages"][0]["title"], on2["pages"][0]["intro"]) == ("Titre B", "Intro A")
    on3 = apply_module(on2, with_place(), "reviews_page", change(True, {"intro": None}))
    assert on3["pages"][0]["intro"] is None and on3["pages"][0]["title"] == "Titre B"
    assert apply_module(on3, with_place(), "reviews_page", change(True)) == on3  # idempotent


def test_disable_removes_the_page_and_the_key() -> None:
    on = apply_module(v2_config(), with_place(), "reviews_page", change(True, {"title": "Perdu"}))
    off = apply_module(on, with_place(), "reviews_page", change(False))
    assert "pages" not in off and valid(off)["pages"] is None
    assert apply_module(v2_config(), with_place(), "reviews_page", change(False)) == v2_config()  # déjà éteint


def test_works_on_v1_site() -> None:
    new = apply_module(make_config(), with_place(), "reviews_page", change(True))
    assert valid(new)["pages"][0]["slug"] == "avis"
    assert view(make_config(), with_place()).status == "off"


@pytest.mark.parametrize(("status", "plan", "expected"), [
    ("TRIAL", None, "active"), ("ACTIVE", "ESSENTIEL", "hidden_by_plan"), ("ACTIVE", "PREMIUM", "active"),
])
async def test_put_module_route(status: str, plan: str | None, expected: str) -> None:
    async with api(repo=repo_with(v2_config(), status=status, plan=plan, google_place_id=PLACE)) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/reviews_page", json={"enabled": True}, headers=HEADERS)
        assert resp.status_code == 200 and resp.json()["module"]["status"] == expected
        assert repo.businesses[BIZ_ID]["site_config"]["pages"] == [PAGE]
        assert len(repo.versions) == 1
        resp = await client.put("/businesses/dupont/modules/reviews_page", json={"enabled": False}, headers=HEADERS)
        assert resp.json()["module"]["status"] == "off"
        assert repo.businesses[BIZ_ID]["site_config"].get("pages") is None


async def test_put_module_route_errors() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):  # pas de google_place_id
        def put(body: dict[str, Any]) -> Any:
            return client.put("/businesses/dupont/modules/reviews_page", json=body, headers=HEADERS)

        assert (await put({"enabled": True})).status_code == 422
        assert (await put({"enabled": True, "params": {"googleReviewUrl": "http://g.page/r/a"}})).status_code == 422
        assert not repo.versions


# --- Concierge et Copywriter ---------------------------------------------------------------------------------------


def test_concierge_cannot_touch_pages() -> None:
    for name in ("SET_PAGES", "ADD_PAGE", "SET_REVIEWS_PAGE", "ENABLE_REVIEWS_PAGE", "SET_GOOGLE_REVIEW_URL"):
        assert name not in OP_NAMES
        with pytest.raises(UnknownOpError):
            parse_operation({"op": name, "value": "x"})
    for section_type in ("avis", "reviews", "pages"):
        with pytest.raises(ValueError):
            parse_operation({"op": "ADD_SECTION", "sectionType": section_type, "variant": "x"})
    base = make_config()
    base["pages"] = copy.deepcopy([PAGE])
    built = build({"op": "SET_HEADLINE", "value": "Nouveau titre"}, config=base)
    out = apply_stored_operations(base, built.operations, built.photos).model_dump(mode="json")
    assert out["hero"]["headline"] == "Nouveau titre" and out["pages"] == [PAGE]


def test_concierge_operation_models_have_no_pages_field() -> None:
    from agents.concierge import _OP_ADAPTER

    schema = str(_OP_ADAPTER.json_schema())
    assert "pages" not in schema.lower() and "googleReviewUrl" not in schema


def test_copywriter_regeneration_keeps_pages_and_never_creates_them() -> None:
    new = SiteConfig.model_validate(make_config())
    assert new.pages is None
    assert keep_existing_layout(new, None).pages is None
    assert keep_existing_layout(new, make_config()).pages is None
    kept = keep_existing_layout(new, {"pages": [PAGE]})  # site v1 précédent
    assert kept.model_dump(mode="json")["pages"] == [PAGE]
    previous = {**v2_config(), "pages": [PAGE]}
    again = keep_existing_layout(SiteConfig.model_validate(v2_config()), previous)
    assert again.model_dump(mode="json")["pages"] == [PAGE]


# --- affiche QR ----------------------------------------------------------------------------------------------------


def svg_matrix(svg: str, border: int = 4) -> list[list[int]]:
    """Reconstruit la matrice de modules depuis le chemin SVG de segno (M x y.5 h n m dx dy ...)."""
    match = re.search(r'<path[^>]*class="qrline"[^>]*\sd="([^"]+)"|<path[^>]*\sd="([^"]+)"[^>]*class="qrline"', svg)
    assert match is not None
    data = match.group(1) or match.group(2)
    size = int(re.search(r'width="(\d+)"', svg).group(1)) // 10 - 2 * border  # type: ignore[union-attr]
    grid = [[0] * size for _ in range(size)]
    x = y = 0.0
    for cmd, a, b in re.findall(r"([Mmh])(-?[0-9.]+)(?: (-?[0-9.]+))?", data):
        if cmd == "M":
            x, y = float(a), float(b)
        elif cmd == "m":
            x, y = x + float(a), y + float(b)
        else:
            row = int(y) - border
            for col in range(int(x) - border, int(x) - border + int(float(a))):
                grid[row][col] = 1
            x += float(a)
    return grid


def test_qr_svg_valid_safe_and_encodes_url() -> None:
    url = "https://dupont.vitro.test/avis"
    svg = reviews_qr_svg(url).decode("utf-8")
    assert svg.startswith("<svg") and svg.rstrip().endswith("</svg>")
    assert "<script" not in svg.lower() and "javascript:" not in svg.lower() and "onload" not in svg.lower()
    expected = segno.make(url, error="m", micro=False, boost_error=False)
    assert expected.error == "M"
    assert svg_matrix(svg) == [[int(c) for c in row] for row in expected.matrix]
    other = segno.make("https://autre.vitro.test/avis", error="m", micro=False, boost_error=False)
    assert svg_matrix(svg) != [[int(c) for c in row] for row in other.matrix]
    assert f'width="{(len(expected.matrix) + 8) * 10}"' in svg  # bordure de 4 modules


def test_qr_refuses_non_https() -> None:
    for bad in ("http://x.fr/avis", "javascript:alert(1)", "/avis"):
        with pytest.raises(ValueError):
            reviews_qr_svg(bad)


def test_public_reviews_url_from_settings_or_custom_domain() -> None:
    base = get_settings().preview_base_domain
    assert public_reviews_url("dupont", None) == f"https://dupont.{base}/avis"
    assert public_reviews_url("dupont", "Boulangerie-Dupont.fr") == "https://boulangerie-dupont.fr/avis"
    assert public_reviews_url("dupont", "  ") == f"https://dupont.{base}/avis"


async def test_poster_route() -> None:
    cfg = {**v2_config(), "pages": [PAGE]}
    async with api(repo=repo_with(cfg)) as (client, repo, *_):
        resp = await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)
        assert resp.status_code == 200 and resp.headers["content-type"].startswith("image/svg+xml")
        assert resp.content == reviews_qr_svg(public_reviews_url("dupont", None))
        assert "default-src 'none'" in resp.headers["content-security-policy"]
        repo.businesses[BIZ_ID]["custom_domain"] = "boulangerie-dupont.fr"
        resp = await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)
        assert resp.content == reviews_qr_svg("https://boulangerie-dupont.fr/avis")
        free = await client.get("/businesses/dupont/reviews-poster.svg?url=https://evil.fr/avis", headers=HEADERS)
        assert free.content == resp.content  # aucun paramètre libre
        assert (await client.get("/businesses/inconnu/reviews-poster.svg", headers=HEADERS)).status_code == 404
        client.headers.pop("Authorization", None)
        assert (await client.get("/businesses/dupont/reviews-poster.svg")).status_code in (401, 403)


async def test_poster_route_requires_enabled_page() -> None:
    async with api(repo=repo_with(v2_config())) as (client, *_):
        resp = await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)
        assert resp.status_code == 409 and "/avis" in resp.json()["detail"]


async def test_poster_route_refuses_page_hidden_by_plan() -> None:
    cfg = {**v2_config(), "pages": [PAGE]}
    async with api(repo=repo_with(cfg, status="ACTIVE", plan="ESSENTIEL")) as (client, *_):
        resp = await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)
        assert resp.status_code == 409 and "pas visible" in resp.json()["detail"]
    async with api(repo=repo_with(cfg, status="ACTIVE", plan="PREMIUM")) as (client, *_):
        assert (await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)).status_code == 200
    async with api(repo=repo_with(cfg, status="TRIAL")) as (client, repo, *_):
        assert (await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)).status_code == 200
        repo.businesses[BIZ_ID]["status_changed_at"] = "2020-01-01T00:00:00+00:00"  # essai vieux : en veille
        resp = await client.get("/businesses/dupont/reviews-poster.svg", headers=HEADERS)
        assert resp.status_code == 409 and "pas visible" in resp.json()["detail"]
