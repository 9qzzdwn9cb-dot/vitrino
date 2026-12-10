"""Étape 43 : modules activables par commerce (registre, déduction des statuts, apply, routes). Aucun appel externe."""

from __future__ import annotations

import copy
from datetime import date, timedelta
from typing import Any

import pytest

from agents.concierge import QUOTE_FOUNDER_ONLY_MESSAGE
from core.layout import paris_today
from core.modules import (
    MODULES,
    ModuleChange,
    ModuleError,
    apply_module,
    describe_module,
    describe_modules,
    quote_state,
)
from schemas.site_config import SiteConfig
from tests.test_concierge import BIZ_ID, FakeRepo, api, build, configure_secret, make_config, make_raw_data  # noqa: F401
from tests.test_concierge_layout import CAT, GAL, HDR, HERO, PRA, TES, v2_config

HEADERS = {"X-Vitro-Admin": "alex@vitro.test"}
FLASH = {"type": "flash_banner", "variant": "strip"}
FAQ_SEC = {"type": "faq", "variant": "accordion"}
QUOTE = {"type": "quote_request", "variant": "standard"}
QA = [{"question": f"Question {i} ?", "answer": f"Réponse {i}."} for i in range(4)]
BOOKING = "https://www.planity.com/dupont-lyon"
TODAY = date(2026, 11, 27)


def iso(delta: int) -> str:
    return (paris_today() + timedelta(days=delta)).isoformat()


def banner(**over: Any) -> dict[str, Any]:
    return {"text": "Fermé pour congés", "kind": "closure", "startsOn": None, "endsOn": iso(10), **over}


def cfg_with(*sections: dict[str, str], **extra: Any) -> dict[str, Any]:
    """Site v2 de test (sections au choix, champs en plus) ; validé par SiteConfig, comme tout site stocké."""
    cfg = v2_config()
    cfg["sections"] = list(sections) or cfg["sections"]
    cfg.update(extra)
    SiteConfig.model_validate(cfg)
    return cfg


def biz(status: str = "TRIAL", plan: str | None = None, **raw_over: Any) -> dict[str, Any]:
    return {"id": BIZ_ID, "slug": "dupont", "status": status, "plan": plan,
            "raw_data": {**make_raw_data(), **raw_over}}


def view(key: str, cfg: dict[str, Any], business: dict[str, Any] | None = None) -> Any:
    return describe_module(key, cfg, business or biz(), TODAY if key == "flash_banner" else None)


def change(enabled: bool, params: dict[str, Any] | None = None) -> ModuleChange:
    return ModuleChange(enabled=enabled, params=params)


def sec_types(cfg: dict[str, Any]) -> list[str]:
    return [s["type"] for s in cfg["sections"]]


def valid(cfg: dict[str, Any]) -> dict[str, Any]:
    return SiteConfig.model_validate(cfg).model_dump(mode="json")


# --- registre et déduction --------------------------------------------------------------------------------------------


def test_registry_lists_all_modules_in_order() -> None:
    views = describe_modules(v2_config(), biz())
    assert [m.key for m in views] == list(MODULES) == [
        "flash_banner", "faq", "quote_request", "booking_button", "gallery", "testimonials",
        "reviews_page", "missed_call_net", "sub_pages"]
    assert all(m.label and m.message for m in views)


def test_default_v2_statuses() -> None:
    by = {m.key: m for m in describe_modules(v2_config(), biz())}
    assert (by["gallery"].enabled, by["gallery"].status) == (True, "active")
    assert (by["testimonials"].enabled, by["testimonials"].status) == (True, "active")
    assert (by["faq"].enabled, by["faq"].status) == (False, "off")
    assert (by["quote_request"].enabled, by["quote_request"].status) == (False, "off")
    assert (by["flash_banner"].enabled, by["flash_banner"].status) == (False, "off")
    assert (by["booking_button"].enabled, by["booking_button"].status) == (False, "unavailable")  # aucun lien connu
    for key in ("missed_call_net", "sub_pages"):
        assert (by[key].enabled, by[key].status, by[key].settable) == (False, "coming_soon", False)
    assert (by["reviews_page"].enabled, by["reviews_page"].status, by["reviews_page"].settable) == (False, "unavailable", True)


def test_v1_site_section_modules_unavailable_with_v2_message() -> None:
    by = {m.key: m for m in describe_modules(make_config(), biz())}
    for key in ("flash_banner", "faq", "quote_request", "gallery", "testimonials"):
        assert by[key].status == "unavailable" and "v2" in by[key].message and not by[key].enabled
    assert by["booking_button"].status == "unavailable" and "v2" not in by["booking_button"].message  # indépendant


def test_flash_banner_status_active_and_expired_paris_day() -> None:
    cfg = cfg_with(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(endsOn="2026-11-27"))
    v = view("flash_banner", cfg)
    assert (v.enabled, v.status) == (True, "active") and v.params["text"] == "Fermé pour congés"
    expired = cfg_with(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(endsOn="2026-11-26"))
    v = view("flash_banner", expired)
    assert (v.enabled, v.status) == (False, "expired") and "26/11/2026" in v.message


def test_faq_status_needs_three_items_message() -> None:
    v = view("faq", cfg_with(faq=QA[:2]))
    assert v.status == "off" and "au moins 3" in v.message and v.params == {"items": QA[:2]}
    assert view("faq", cfg_with(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA)).status == "active"


def test_gallery_and_testimonials_unavailable() -> None:
    few = v2_config(HDR, HERO, CAT, PRA, photos=2)
    assert view("gallery", few).status == "unavailable"
    no_reviews = v2_config(HDR, HERO, CAT, PRA)
    no_reviews["socialProof"]["featuredReviews"] = []
    assert view("testimonials", no_reviews).status == "unavailable"
    assert view("gallery", v2_config(HDR, HERO, CAT, PRA)).status == "off"


@pytest.mark.parametrize(("status", "plan", "expected"), [
    ("TRIAL", None, "active"), ("TRIAL", "ESSENTIEL", "active"), ("ACTIVE", "PREMIUM", "active"),
    ("PAST_DUE", "PREMIUM", "active"), ("ACTIVE", "ESSENTIEL", "hidden"), ("ACTIVE", None, "hidden"),
    ("PAST_DUE", None, "hidden"), ("GENERATED", "PREMIUM", "preview"), ("READY_TO_SEND", None, "preview"),
])
def test_quote_state_rule(status: str, plan: str | None, expected: str) -> None:
    assert quote_state(status, plan) == expected


def test_quote_request_status_by_plan_and_fallback() -> None:
    on = cfg_with(HDR, HERO, CAT, QUOTE, PRA, quoteRequest={"services": ["Devis"]})
    assert view("quote_request", on, biz("TRIAL")).status == "active"
    assert view("quote_request", on, biz("ACTIVE", "PREMIUM")).status == "active"
    hidden = view("quote_request", on, biz("ACTIVE", "ESSENTIEL"))
    assert (hidden.status, hidden.enabled) == ("hidden_by_plan", True) and "Premium" in hidden.message
    demo = view("quote_request", on, biz("GENERATED"))
    assert demo.status == "active" and "Aperçu désactivé" in demo.message
    no_services = cfg_with(HDR, HERO, CAT, QUOTE, PRA)
    assert view("quote_request", no_services, biz("TRIAL")).status == "fallback"
    assert view("quote_request", v2_config(), biz("ACTIVE", None)).status == "off"  # coupé : pas de masquage à signaler


def test_booking_status() -> None:
    cfg = v2_config()
    assert view("booking_button", cfg).status == "unavailable"
    known = view("booking_button", cfg, biz(external_booking_url=BOOKING))
    assert (known.status, known.params) == ("off", {"url": None, "knownUrl": BOOKING})
    cfg["hero"]["ctaLink"] = BOOKING
    on = view("booking_button", cfg, biz(external_booking_url=BOOKING))
    assert (on.enabled, on.status, on.params["url"]) == (True, "active", BOOKING)
    cfg["hero"]["ctaLink"] = "https://www.google.com/maps/search/?api=1&query=Lyon"  # repli itinéraire : pas une réservation
    assert not view("booking_button", cfg).enabled


# --- apply : flash_banner ---------------------------------------------------------------------------------------------


def test_flash_banner_on_off_roundtrip() -> None:
    cfg = v2_config()
    before = copy.deepcopy(cfg)
    on = apply_module(cfg, biz(), "flash_banner", change(True, banner()))
    assert cfg == before  # pure
    assert sec_types(on)[0] == "flash_banner" and on["flashBanner"]["text"] == "Fermé pour congés"
    valid(on)
    off = apply_module(on, biz(), "flash_banner", change(False))
    assert "flash_banner" not in sec_types(off) and off["flashBanner"] is None
    valid(off)


def test_flash_banner_errors() -> None:
    cfg = v2_config()
    with pytest.raises(ModuleError, match="date de fin"):
        apply_module(cfg, biz(), "flash_banner", change(True))
    with pytest.raises(ModuleError, match="déjà passée"):
        apply_module(cfg, biz(), "flash_banner", change(True, banner(endsOn=iso(-1))))
    with pytest.raises(ModuleError, match="invalides"):
        apply_module(cfg, biz(), "flash_banner", change(True, {"text": "x", "kind": "promo", "endsOn": iso(1)}))
    with pytest.raises(ModuleError) as exc:
        apply_module(make_config(), biz(), "flash_banner", change(True, banner()))
    assert exc.value.status_code == 409 and "v2" in str(exc.value)


# --- apply : faq ------------------------------------------------------------------------------------------------------


def test_faq_on_needs_three_items_off_keeps_items() -> None:
    cfg = cfg_with(faq=QA[:2])
    with pytest.raises(ModuleError, match="au moins 3"):
        apply_module(cfg, biz(), "faq", change(True))
    on = apply_module(cfg, biz(), "faq", change(True, {"items": QA}))
    assert sec_types(on)[-2:] == ["faq", "practical_info"] and len(on["faq"]) == 4
    valid(on)
    off = apply_module(on, biz(), "faq", change(False))
    assert "faq" not in sec_types(off) and off["faq"] == on["faq"]  # réglages conservés
    again = apply_module(off, biz(), "faq", change(True))  # rallumée sans rien ressaisir
    assert "faq" in sec_types(again)
    valid(again)


def test_faq_items_edit_while_off_and_limits() -> None:
    off = apply_module(v2_config(), biz(), "faq", change(False, {"items": QA[:1]}))
    assert off["faq"] == QA[:1] and "faq" not in sec_types(off)
    with pytest.raises(ModuleError):
        apply_module(v2_config(), biz(), "faq", change(True, {"items": QA * 3}))  # > 8
    with pytest.raises(ModuleError, match="invalides"):
        apply_module(v2_config(), biz(), "faq", change(True, {"items": QA, "extra": 1}))


# --- apply : quote_request --------------------------------------------------------------------------------------------


def test_quote_on_after_catalog_off_keeps_services() -> None:
    cfg = v2_config()
    on = apply_module(cfg, biz(), "quote_request", change(True, {"services": ["Devis plomberie", "Dépannage"]}))
    assert sec_types(on)[sec_types(on).index("catalog") + 1] == "quote_request"
    assert on["quoteRequest"] == {"services": ["Devis plomberie", "Dépannage"]}
    valid(on)
    off = apply_module(on, biz(), "quote_request", change(False))
    assert "quote_request" not in sec_types(off) and off["quoteRequest"] == on["quoteRequest"]
    again = apply_module(off, biz(), "quote_request", change(True))
    assert again["quoteRequest"] == on["quoteRequest"]
    with pytest.raises(ModuleError):
        apply_module(cfg, biz(), "quote_request", change(True, {"services": ["a", "a"]}))
    with pytest.raises(ModuleError, match="v2"):
        apply_module(make_config(), biz(), "quote_request", change(True))


def test_quote_allowed_even_when_plan_hides_it() -> None:  # préparation avant le passage en Premium
    on = apply_module(v2_config(), biz("ACTIVE", "ESSENTIEL"), "quote_request", change(True))
    assert "quote_request" in sec_types(on)


# --- apply : booking_button -------------------------------------------------------------------------------------------


def test_booking_on_off_with_known_link() -> None:
    business = biz(external_booking_url=BOOKING)
    on = apply_module(v2_config(), business, "booking_button", change(True))
    assert (on["hero"]["ctaLink"], on["hero"]["ctaText"]) == (BOOKING, "Réserver")
    valid(on)
    off = apply_module(on, business, "booking_button", change(False))
    assert (off["hero"]["ctaLink"], off["hero"]["ctaText"]) == ("tel:+33465710000", "Appeler")
    valid(off)
    assert apply_module(off, business, "booking_button", change(False)) == off  # déjà éteint


def test_booking_material_link_and_priority() -> None:
    mat = {**make_raw_data()["material"], "booking_url": "https://www.doctolib.fr/x"}
    business = {**biz(), "raw_data": {**make_raw_data(), "material": mat}}
    assert apply_module(v2_config(), business, "booking_button", change(True))["hero"]["ctaLink"] == mat["booking_url"]
    both = {**business, "raw_data": {**business["raw_data"], "external_booking_url": BOOKING}}
    assert apply_module(v2_config(), both, "booking_button", change(True))["hero"]["ctaLink"] == BOOKING


def test_booking_founder_url_validated_and_works_on_v1() -> None:
    on = apply_module(make_config(), biz(), "booking_button", change(True, {"url": "https://resa.example.fr/x"}))
    assert on["hero"]["ctaLink"] == "https://resa.example.fr/x"
    valid(on)
    with pytest.raises(ModuleError, match="Aucun lien"):
        apply_module(v2_config(), biz(), "booking_button", change(True))
    for bad in ("http://resa.example.fr", "javascript:alert(1)", "tel:+33465710000", "mailto:a@b.fr", "résa"):
        with pytest.raises(ModuleError, match="invalides"):
            apply_module(v2_config(), biz(), "booking_button", change(True, {"url": bad}))


def test_booking_off_without_phone_is_refused() -> None:
    cfg = v2_config()
    cfg["hero"]["ctaLink"] = BOOKING
    cfg["legal"]["contact"] = "contact@dupont.fr"
    no_phone = {**biz(), "raw_data": {k: v for k, v in make_raw_data().items() if k != "phone"}}
    with pytest.raises(ModuleError) as exc:
        apply_module(cfg, no_phone, "booking_button", change(False))
    assert exc.value.status_code == 409 and "téléphone" in str(exc.value)
    cfg["legal"]["contact"] = "+33465710000"  # le contact légal sert de repli
    assert apply_module(cfg, no_phone, "booking_button", change(False))["hero"]["ctaLink"] == "tel:+33465710000"


# --- apply : gallery / testimonials -----------------------------------------------------------------------------------


def test_gallery_on_off_and_limits() -> None:
    cfg = v2_config(HDR, HERO, CAT, TES, PRA)
    on = apply_module(cfg, biz(), "gallery", change(True))
    assert sec_types(on) == ["header", "hero", "catalog", "gallery", "testimonials", "practical_info"]
    assert next(s for s in on["sections"] if s["type"] == "gallery")["variant"] == "masonry-grid"
    valid(on)
    off = apply_module(on, biz(), "gallery", change(False))
    assert "gallery" not in sec_types(off) and len(off["gallery"]) == 3  # photos conservées
    swiped = apply_module(on, biz(), "gallery", change(True, {"variant": "carousel-swipe"}))
    assert next(s for s in swiped["sections"] if s["type"] == "gallery")["variant"] == "carousel-swipe"
    with pytest.raises(ModuleError, match="inconnue"):
        apply_module(cfg, biz(), "gallery", change(True, {"variant": "zzz"}))
    with pytest.raises(ModuleError, match="4 photos"):
        apply_module(cfg, biz(), "gallery", change(True, {"variant": "before-after"}))
    few = v2_config(HDR, HERO, CAT, PRA, photos=2)
    with pytest.raises(ModuleError) as exc:
        apply_module(few, biz(), "gallery", change(True))
    assert exc.value.status_code == 409 and "3 photos" in str(exc.value)


def test_gallery_placed_after_quote_request() -> None:
    cfg = v2_config(HDR, HERO, CAT, QUOTE, PRA)
    assert sec_types(apply_module(cfg, biz(), "gallery", change(True))) == [
        "header", "hero", "catalog", "quote_request", "gallery", "practical_info"]


def test_testimonials_on_off_and_position() -> None:
    cfg = v2_config(HDR, HERO, CAT, GAL, PRA)
    cfg["socialProof"]["reviewCount"] = 50
    on = apply_module(cfg, biz(), "testimonials", change(True))
    assert sec_types(on) == ["header", "hero", "catalog", "gallery", "testimonials", "practical_info"]
    valid(on)
    popular = copy.deepcopy(cfg)
    popular["socialProof"]["reviewCount"] = 120
    assert sec_types(apply_module(popular, biz(), "testimonials", change(True)))[2] == "testimonials"  # après le hero
    off = apply_module(on, biz(), "testimonials", change(False))
    assert "testimonials" not in sec_types(off) and len(off["socialProof"]["featuredReviews"]) == 2
    empty = copy.deepcopy(cfg)
    empty["socialProof"]["featuredReviews"] = []
    with pytest.raises(ModuleError) as exc:
        apply_module(empty, biz(), "testimonials", change(True))
    assert exc.value.status_code == 409


def test_max_sections_refused_with_readable_message() -> None:
    full = cfg_with(FLASH, HDR, HERO, CAT, QUOTE, TES, FAQ_SEC, PRA, flashBanner=banner(), faq=QA)
    assert len(full["sections"]) == 8
    from core import modules

    original = modules.MAX_SECTIONS
    modules.MAX_SECTIONS = 8
    try:
        with pytest.raises(ModuleError, match="maximum") as exc:
            apply_module(full, biz(), "gallery", change(True))
        assert exc.value.status_code == 409
    finally:
        modules.MAX_SECTIONS = original
    assert len(apply_module(full, biz(), "gallery", change(True))["sections"]) == 9


def test_coming_soon_modules_refuse_everything() -> None:
    for key in ("missed_call_net", "sub_pages"):
        for enabled in (True, False):
            with pytest.raises(ModuleError) as exc:
                apply_module(v2_config(), biz(), key, change(enabled))
            assert exc.value.status_code == 409 and "pas encore disponible" in str(exc.value)


def test_unknown_module_key() -> None:
    with pytest.raises(ModuleError) as exc:
        apply_module(v2_config(), biz(), "nope", change(True))
    assert exc.value.status_code == 404


# --- Concierge : jamais le devis -------------------------------------------------------------------------------------


def test_concierge_cannot_touch_quote_request() -> None:
    out = build({"op": "ADD_SECTION", "sectionType": "quote_request"}, config=v2_config())
    assert not out.operations and QUOTE_FOUNDER_ONLY_MESSAGE in " ".join(out.rejected + out.fixable_errors)
    out = build({"op": "REMOVE_SECTION", "sectionType": "quote_request"},
                config=cfg_with(HDR, HERO, CAT, QUOTE, PRA))
    assert not out.operations
    out = build({"op": "SET_SECTION_VARIANT", "sectionType": "quote_request", "variant": "standard"},
                config=cfg_with(HDR, HERO, CAT, QUOTE, PRA))
    assert not out.operations


# --- routes ----------------------------------------------------------------------------------------------------------


def repo_with(cfg: dict[str, Any], status: str = "TRIAL", plan: str | None = None, **raw_over: Any) -> FakeRepo:
    repo = FakeRepo(status=status)
    repo.businesses[BIZ_ID].update(site_config=cfg, plan=plan)
    repo.businesses[BIZ_ID]["raw_data"].update(raw_over)
    return repo


async def test_get_modules_route() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        resp = await client.get("/businesses/dupont/modules", headers=HEADERS)
        assert resp.status_code == 200
        modules = resp.json()["modules"]
        assert [m["key"] for m in modules][:3] == ["flash_banner", "faq", "quote_request"]
        assert set(modules[0]) == {"key", "label", "enabled", "status", "message", "params", "requires", "settable"}
        assert not repo.versions
        assert (await client.get("/businesses/inconnu/modules", headers=HEADERS)).status_code == 404


async def test_routes_require_auth() -> None:
    async with api(repo=repo_with(v2_config())) as (client, *_):
        client.headers.pop("Authorization", None)
        assert (await client.get("/businesses/dupont/modules")).status_code in (401, 403)
        assert (await client.put("/businesses/dupont/modules/faq", json={"enabled": False})).status_code in (401, 403)


async def test_put_module_writes_versions_and_revalidates() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with(v2_config()), revalidated=reval) as (
        client, repo, *_
    ):
        pending = await repo.create_task({"business_id": BIZ_ID, "agent_name": "CONCIERGE",
                                          "action_type": "EDIT_SITE", "status": "PENDING_APPROVAL", "payload": {}})
        resp = await client.put("/businesses/dupont/modules/faq", json={"enabled": True, "params": {"items": QA}},
                                headers=HEADERS)
        assert resp.status_code == 200
        body = resp.json()
        assert set(body) == {"ok", "module", "versionId", "revalidated"} and body["revalidated"] is True
        assert body["module"]["key"] == "faq" and body["module"]["enabled"] is True
        assert body["module"]["status"] == "active" and len(body["module"]["params"]["items"]) == 4
        version = repo.versions[body["versionId"]]
        assert (version["source"], version["created_by"]) == ("EDIT", "alex@vitro.test")
        assert "FAQ" in version["note"] and repo.tasks[pending["id"]]["status"] == "REJECTED"
        assert reval == [("dupont", None)]
        SiteConfig.model_validate(repo.businesses[BIZ_ID]["site_config"])

        resp = await client.put("/businesses/dupont/modules/faq", json={"enabled": False}, headers=HEADERS)
        assert resp.json()["module"]["status"] == "off" and len(resp.json()["module"]["params"]["items"]) == 4
        assert len(reval) == 2


async def test_put_module_unchanged_writes_nothing() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with(v2_config()), revalidated=reval) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/faq", json={"enabled": False}, headers=HEADERS)
        assert resp.status_code == 200 and resp.json()["versionId"] is None and resp.json()["revalidated"] is False
        assert not repo.versions and not reval


async def test_put_quote_route_by_plan() -> None:
    async with api(repo=repo_with(v2_config(), status="ACTIVE", plan="ESSENTIEL")) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/quote_request",
                                json={"enabled": True, "params": {"services": ["Devis"]}}, headers=HEADERS)
        assert resp.status_code == 200 and resp.json()["module"]["status"] == "hidden_by_plan"
    async with api(repo=repo_with(v2_config(), status="ACTIVE", plan="PREMIUM")) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/quote_request", json={"enabled": True}, headers=HEADERS)
        assert resp.json()["module"]["status"] == "fallback"


async def test_put_booking_route() -> None:
    async with api(repo=repo_with(v2_config(), external_booking_url=BOOKING)) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/booking_button", json={"enabled": True}, headers=HEADERS)
        assert resp.status_code == 200 and resp.json()["module"]["params"]["url"] == BOOKING
        assert repo.businesses[BIZ_ID]["site_config"]["hero"]["ctaText"] == "Réserver"
        resp = await client.put("/businesses/dupont/modules/booking_button", json={"enabled": False}, headers=HEADERS)
        assert resp.json()["module"]["status"] == "off"
        assert repo.businesses[BIZ_ID]["site_config"]["hero"]["ctaLink"] == "tel:+33465710000"


async def test_put_module_errors() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        put = lambda key, body: client.put(f"/businesses/dupont/modules/{key}", json=body, headers=HEADERS)  # noqa: E731
        assert (await put("missed_call_net", {"enabled": True})).status_code == 409
        assert (await put("sub_pages", {"enabled": False})).status_code == 409
        assert (await put("nope", {"enabled": True})).status_code == 404
        assert (await put("faq", {"enabled": True})).status_code == 422  # pas de questions
        assert (await put("flash_banner", {"enabled": True, "params": {"text": ""}})).status_code == 422
        assert (await put("faq", {"enabled": "oui"})).status_code == 422  # corps invalide
        assert (await put("faq", {"enabled": True, "extra": 1})).status_code == 422
        assert (await put("faq", {})).status_code == 422
        assert (await client.put("/businesses/zzz/modules/faq", json={"enabled": False}, headers=HEADERS)
                ).status_code == 404
        assert not repo.versions


async def test_put_module_v1_site_and_non_editable_status() -> None:
    async with api(repo=repo_with(make_config())) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/gallery", json={"enabled": True}, headers=HEADERS)
        assert resp.status_code == 409 and "v2" in resp.json()["detail"] and not repo.versions
    async with api(repo=repo_with(v2_config(), status="CHURNED")) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/modules/gallery", json={"enabled": False}, headers=HEADERS)
        assert resp.status_code == 409 and not repo.versions


# --- corrections : bandeau programmé, veille, texte du bouton ---------------------------------------------------------


def test_flash_banner_scheduled_before_start() -> None:
    cfg = cfg_with(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(startsOn="2026-11-28", endsOn="2026-12-05"))
    v = view("flash_banner", cfg)
    assert (v.enabled, v.status) == (True, "scheduled") and "28/11/2026" in v.message and "05/12/2026" in v.message
    started = cfg_with(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(startsOn="2026-11-27", endsOn="2026-12-05"))
    assert view("flash_banner", started).status == "active"


def test_quote_hidden_when_trial_hibernating() -> None:
    on = cfg_with(HDR, HERO, CAT, QUOTE, PRA, quoteRequest={"services": ["Devis"]})
    today = date(2026, 11, 27)

    def status(started: str) -> Any:
        business = {**biz("TRIAL"), "status_changed_at": started}
        return describe_module("quote_request", on, business, today)

    assert status("2026-11-19T10:00:00+00:00").status == "hidden_by_plan"  # J+8 : minuit Paris passé
    assert "en veille" in status("2026-11-19T10:00:00+00:00").message
    assert status("2026-11-20T10:00:00+00:00").status == "active"  # J+7
    assert status("2026-11-18T23:30:00+00:00").status == "hidden_by_plan"  # 19/11 à Paris
    assert describe_module("quote_request", on, {**biz("TRIAL")}, today).status == "active"  # date absente
    active = {**biz("ACTIVE", "PREMIUM"), "status_changed_at": "2026-01-01T00:00:00+00:00"}
    assert describe_module("quote_request", on, active, today).status == "active"


def test_booking_keeps_custom_call_text() -> None:
    business = biz(external_booking_url=BOOKING)
    cfg = v2_config()
    cfg["hero"]["ctaText"] = "Appelez-nous"
    on = apply_module(cfg, business, "booking_button", change(True))
    assert on["hero"]["ctaText"] == "Réserver"
    off = apply_module(on, business, "booking_button", change(False))
    assert off["hero"]["ctaText"] == "Appeler" and off["hero"]["ctaLink"].startswith("tel:")
    custom = copy.deepcopy(on)
    custom["hero"]["ctaText"] = "Commander par téléphone"  # texte sans lien avec la réservation : conservé
    assert apply_module(custom, business, "booking_button", change(False))["hero"]["ctaText"] == "Commander par téléphone"
    for text in ("Prendre rendez-vous", "Réserver une table"):
        custom["hero"]["ctaText"] = text
        assert apply_module(custom, business, "booking_button", change(False))["hero"]["ctaText"] == "Appeler"


def test_testimonials_reviews_first_without_catalog_does_not_crash() -> None:
    cfg = v2_config(HDR, HERO, CAT, PRA)
    cfg["socialProof"]["reviewCount"] = 120
    cfg["sections"] = [s for s in cfg["sections"] if s["type"] != "catalog"]
    assert "testimonials" in sec_types(apply_module(cfg, biz(), "testimonials", change(True)))
