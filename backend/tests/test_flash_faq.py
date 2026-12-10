"""Étape 17 : bandeau d'information (flash_banner) et FAQ (schéma, réconciliation, build_faq, Hunter, Copywriter,
Concierge, routes). Aucun appel externe."""

from __future__ import annotations

import copy
import re
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from agents.copywriter import assemble_site_config, keep_existing_layout
from agents.hunter import build_raw_business
from core.faq import build_faq, format_phone
from core.layout import check_new_banner_dates, paris_today, reconcile_sections
from integrations.apify_maps import MapsPlace, extract_amenities
from schemas.site_config import FaqItem, FlashBanner, SiteConfig
from tests.test_concierge import BIZ_ID, FakeRepo, api, build, configure_secret, make_config, ops_reply, propose  # noqa: F401
from tests.test_concierge_layout import CAT, GAL, HDR, HERO, PRA, TES, v2_config
from tests.test_copywriter import _draft, make_raw

FLASH = {"type": "flash_banner", "variant": "strip"}
FAQ_SEC = {"type": "faq", "variant": "accordion"}
QA = [{"question": f"Question {i} ?", "answer": f"Réponse {i}."} for i in range(4)]


def today() -> date:
    return paris_today()


def iso(delta: int = 0) -> str:
    return (today() + timedelta(days=delta)).isoformat()


def banner(**over: Any) -> dict[str, Any]:
    return {"text": "Fermé pour congés", "kind": "closure", "startsOn": None, "endsOn": iso(10), **over}


def v2(*sections: dict[str, str], **extra: Any) -> dict[str, Any]:
    """Site v2 (galerie de 3 photos), SANS validation : certains tests fabriquent volontairement des sites invalides."""
    cfg = make_config()
    cfg["gallery"] = copy.deepcopy(v2_config()["gallery"])
    cfg["archetype"] = "artisanal-warm"
    cfg["sections"] = list(sections) or [HDR, HERO, CAT, GAL, TES, PRA]
    cfg.update(extra)
    return cfg


# --- schéma ---------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["2026-02-30", "2027-02-29", "2026-13-01", "26-01-01", "2026-1-1", "20261124", "demain"])
def test_banner_rejects_invalid_dates(bad: str) -> None:
    with pytest.raises(ValidationError):
        FlashBanner.model_validate(banner(endsOn=bad))
    with pytest.raises(ValidationError):
        FlashBanner.model_validate(banner(startsOn=bad, endsOn="2030-01-01"))


def test_banner_accepts_leap_day() -> None:
    assert FlashBanner.model_validate(banner(endsOn="2028-02-29")).ends_on == "2028-02-29"


def test_banner_period_rules_are_date_independent() -> None:
    with pytest.raises(ValidationError, match="ends_on"):
        FlashBanner.model_validate(banner(startsOn="2026-12-10", endsOn="2026-12-09"))
    FlashBanner.model_validate(banner(startsOn="2026-12-10", endsOn="2026-12-10"))
    FlashBanner.model_validate(banner(startsOn="2026-12-01", endsOn="2026-12-31"))
    FlashBanner.model_validate(banner(startsOn="2026-01-01", endsOn="2026-03-02"))  # 60 jours exactement
    with pytest.raises(ValidationError, match="60 jours"):
        FlashBanner.model_validate(banner(startsOn="2026-01-01", endsOn="2026-03-03"))


def test_banner_text_and_kind_limits() -> None:
    for bad in ({"text": "x" * 141}, {"text": "  "}, {"kind": "promo"}, {"extra": 1}):
        with pytest.raises(ValidationError):
            FlashBanner.model_validate(banner(**bad))


def test_expired_stored_banner_keeps_site_valid() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(startsOn="2020-01-01", endsOn="2020-01-31"))
    assert SiteConfig.model_validate(cfg).flash_banner is not None


def test_section_order_with_banner() -> None:
    ok = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner())
    SiteConfig.model_validate(ok)
    SiteConfig.model_validate(v2(FLASH, HERO, CAT, PRA, flashBanner=banner()))  # sans header
    with pytest.raises(ValidationError, match="1re position"):
        SiteConfig.model_validate(v2(HDR, FLASH, HERO, CAT, PRA, flashBanner=banner()))
    with pytest.raises(ValidationError, match="header doit être en 1re"):
        SiteConfig.model_validate(v2(FLASH, HERO, HDR, CAT, PRA, flashBanner=banner()))
    with pytest.raises(ValidationError, match="hero doit venir juste"):
        SiteConfig.model_validate(v2(FLASH, HDR, CAT, HERO, PRA, flashBanner=banner()))
    with pytest.raises(ValidationError, match="hero doit venir juste"):
        SiteConfig.model_validate(v2(FLASH, CAT, HERO, PRA, flashBanner=banner()))


def test_banner_section_requires_content_and_content_alone_is_fine() -> None:
    with pytest.raises(ValidationError, match="exige un contenu"):
        SiteConfig.model_validate(v2(FLASH, HDR, HERO, CAT, PRA))
    SiteConfig.model_validate(v2(HDR, HERO, CAT, PRA, flashBanner=banner()))


def test_faq_section_needs_three_items_and_max_eight() -> None:
    with pytest.raises(ValidationError, match="au moins 3"):
        SiteConfig.model_validate(v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:2]))
    with pytest.raises(ValidationError, match="au moins 3"):
        SiteConfig.model_validate(v2(HDR, HERO, CAT, FAQ_SEC, PRA))
    SiteConfig.model_validate(v2(HDR, HERO, CAT, {"type": "faq", "variant": "list"}, PRA, faq=QA[:3]))
    SiteConfig.model_validate(v2(HDR, HERO, CAT, PRA, faq=QA[:1]))  # contenu sans section : autorisé
    many = [{"question": f"Q{i} ?", "answer": "R."} for i in range(9)]
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(v2(HDR, HERO, CAT, PRA, faq=many))
    with pytest.raises(ValidationError):
        FaqItem.model_validate({"question": "x" * 141, "answer": "ok"})
    with pytest.raises(ValidationError):
        FaqItem.model_validate({"question": "q", "answer": "x" * 501})


def test_old_sites_without_new_fields_still_validate() -> None:
    cfg = SiteConfig.model_validate(make_config())
    assert cfg.flash_banner is None and cfg.faq is None
    assert "flashBanner" in cfg.model_dump(mode="json", by_alias=True)


# --- fuseau et dates du jour ----------------------------------------------------------------------------------------


def test_paris_day_at_23h30_utc_is_next_day() -> None:
    assert paris_today(datetime(2026, 11, 24, 23, 30, tzinfo=UTC)) == date(2026, 11, 25)  # UTC+1 en hiver
    assert paris_today(datetime(2026, 7, 14, 22, 30, tzinfo=UTC)) == date(2026, 7, 15)  # UTC+2 en été
    assert paris_today(datetime(2026, 11, 24, 22, 30, tzinfo=UTC)) == date(2026, 11, 24)


def test_check_new_banner_dates() -> None:
    now = date(2026, 11, 25)
    check_new_banner_dates("2026-11-25", now)  # aujourd'hui : accepté
    check_new_banner_dates("2027-01-24", now)  # +60 jours : accepté
    with pytest.raises(ValueError, match="déjà passée"):
        check_new_banner_dates("2026-11-24", now)
    with pytest.raises(ValueError, match="60 jours"):
        check_new_banner_dates("2027-01-25", now)


def test_reconcile_expired_banner_removes_content_and_section() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(endsOn="2026-11-24"))
    kept, messages = reconcile_sections(cfg, today=date(2026, 11, 25))
    assert kept["flashBanner"] is None and [s["type"] for s in kept["sections"]] == ["header", "hero", "catalog", "practical_info"]
    assert messages == ["Bandeau d'information retiré : sa date de fin est passée."]
    SiteConfig.model_validate(kept)
    still, none = reconcile_sections(cfg, today=date(2026, 11, 24))  # dernier jour : encore affiché
    assert still["flashBanner"] is not None and not none


def test_reconcile_banner_section_without_content_and_faq_under_three() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:2])
    kept, messages = reconcile_sections(cfg)
    assert [s["type"] for s in kept["sections"]] == ["header", "hero", "catalog", "practical_info"]
    assert len(messages) == 2 and any("FAQ" in m for m in messages) and any("contenu" in m for m in messages)
    assert kept["faq"] == QA[:2]  # le contenu reste


# --- build_faq : aucun fait inventé ---------------------------------------------------------------------------------


def test_build_faq_from_facts_only() -> None:
    raw = make_raw()
    items = build_faq(raw, assemble_site_config(raw, _draft(), seed="x"))
    by_q = {i.question: i.answer for i in items}
    assert by_q["Quels sont vos horaires ?"] == "Mar–Sam : 07h – 19h ; Lundi : fermé"
    assert "5 place Bellecour, 69002 Lyon" in by_q["Où vous trouver ?"]
    assert by_q["Comment réserver ?"] == "Appelez-nous au 04 65 71 00 00."
    assert "Faites-vous des devis ?" not in by_q  # boulangerie, avec prix
    assert not any(re.search(r"https?://|www\.", i.answer) for i in items)


def test_build_faq_online_booking_names_platform_without_url() -> None:
    raw = make_raw(external_booking_url="https://www.planity.com/dupont?utm_source=g")
    answer = {i.question: i.answer for i in build_faq(raw, assemble_site_config(raw, _draft(), seed="x"))}[
        "Comment réserver ?"]
    assert answer == "Vous pouvez réserver en ligne sur Planity, ou par téléphone au 04 65 71 00 00."
    no_phone = make_raw(external_booking_url="https://www.doctolib.fr/x", phone=None, email="a@b.fr")
    answer = {i.question: i.answer for i in build_faq(no_phone, assemble_site_config(no_phone, _draft(), seed="x"))}[
        "Comment réserver ?"]
    assert answer == "Vous pouvez réserver en ligne sur Doctolib."


def test_build_faq_booking_link_from_old_site_material() -> None:
    raw = make_raw(material={"extracted_at": "2026-11-01T00:00:00Z", "booking_url": "https://www.thefork.fr/r/1"})
    answer = {i.question: i.answer for i in build_faq(raw, assemble_site_config(raw, _draft(), seed="x"))}[
        "Comment réserver ?"]
    assert "TheFork" in answer and "thefork.fr" not in answer


def _faq_q(raw: Any, cfg_raw: Any = None) -> dict[str, str]:
    return {i.question: i.answer for i in build_faq(raw, assemble_site_config(cfg_raw or raw, _draft(), seed="x"))}


def test_build_faq_quote_needs_a_real_signal_and_a_phone() -> None:
    services = [{"name": "Dépannage"}, {"name": "Installation"}]
    # artisan sans signal « devis » : pas de question (plus de déduction par la niche)
    assert "Faites-vous des devis ?" not in _faq_q(make_raw(niche="plombier", services=services))
    for field in ({"description": "Plombier, devis gratuit sous 48 h"}, {"categories": ["Plombier", "Devis"]},
                  {"services": [{"name": "Dépannage"}, {"name": "Devis sur place", "description": "Gratuit"}]}):
        by_q = _faq_q(make_raw(niche="plombier", **{"services": services, **field}))
        assert by_q["Faites-vous des devis ?"] == "Oui, sur demande : contactez-nous par téléphone au 04 65 71 00 00."
        assert "@" not in by_q["Faites-vous des devis ?"]
    signal_in_material = make_raw(niche="plombier", services=services, material={
        "extracted_at": "2026-11-01T00:00:00Z", "services": [{"name": "Demande de DEVIS"}]})
    assert "Faites-vous des devis ?" in _faq_q(signal_in_material)
    with_prices = make_raw(niche="plombier", description="devis", services=[{"name": "Dépannage", "price": "80 €"}])
    assert "Faites-vous des devis ?" not in _faq_q(with_prices)
    no_phone = make_raw(niche="plombier", description="devis", services=services, phone=None, email="p@x.fr")
    assert "Faites-vous des devis ?" not in _faq_q(no_phone)
    assert "Comment réserver ?" not in _faq_q(no_phone)  # l'e-mail n'est jamais utilisé dans la FAQ
    assert not any("@" in a for a in _faq_q(no_phone).values())


def test_build_faq_amenities_and_limits() -> None:
    raw = make_raw(amenities={"payments": ["Cartes de crédit", "Espèces"], "accessibility": ["Entrée accessible"],
                              "parking": ["Parking gratuit"]})
    items = build_faq(raw, assemble_site_config(raw, _draft(), seed="x"))
    by_q = {i.question: i.answer for i in items}
    assert by_q["Quels moyens de paiement acceptez-vous ?"] == "Paiements acceptés : Cartes de crédit, Espèces."
    assert by_q["Le lieu est-il accessible ?"] == "Accessibilité : Entrée accessible."
    assert by_q["Peut-on se garer à proximité ?"] == "Stationnement : Parking gratuit."
    assert len(items) <= 8
    long = make_raw(amenities={"payments": [f"Moyen de paiement numéro {i} très détaillé" * 2 for i in range(10)]})
    for item in build_faq(long, assemble_site_config(long, _draft(), seed="x")):
        assert len(item.answer) <= 500


def test_amenity_labels_are_translated_or_ignored() -> None:
    from core.faq import translate_label

    assert translate_label("Credit cards") == "Cartes de crédit"
    assert translate_label("NFC mobile payments") == "Paiements mobiles NFC"
    assert translate_label("Wheelchair accessible entrance") == "Entrée accessible en fauteuil roulant"
    assert translate_label("Free street parking") == "Stationnement gratuit dans la rue"
    assert translate_label("Cartes de crédit") == "Cartes de crédit"  # français connu : tel quel
    assert translate_label("Chèques") == "Chèques" and translate_label("Titres-restaurant") == "Titres-restaurant"
    assert translate_label("Entrée accessible aux personnes à mobilité réduite") is not None  # accents : français
    assert translate_label("Dogs allowed") is None and translate_label("Gender-neutral restroom") is None
    raw = make_raw(amenities={"payments": ["Credit cards", "Cash", "Bitcoin accepted"],
                              "accessibility": ["Hearing loop"], "parking": ["Free parking lot", "Valet"]})
    by_q = _faq_q(raw)
    assert by_q["Quels moyens de paiement acceptez-vous ?"] == "Paiements acceptés : Cartes de crédit, Espèces."
    assert "Le lieu est-il accessible ?" not in by_q
    assert by_q["Peut-on se garer à proximité ?"] == "Stationnement : Parking gratuit."


def test_build_faq_nothing_invented_without_facts() -> None:
    raw = make_raw(opening_hours=[], phone=None, email="d@x.fr")
    cfg = assemble_site_config(raw, _draft(), seed="x")
    assert cfg["practicalInfo"]["hours"] == ["Horaires : nous contacter"]
    questions = [i.question for i in build_faq(raw, cfg)]
    assert questions == ["Où vous trouver ?"]  # ni horaires (texte de secours), ni réservation, ni devis
    assert "faq" not in cfg  # < 3 questions : pas de FAQ


def test_every_answer_uses_known_facts_only() -> None:
    raw = make_raw(external_booking_url="https://www.planity.com/d", email="d@x.fr",
                   amenities={"payments": ["Espèces"]})
    cfg = assemble_site_config(raw, _draft(), seed="x")
    known = " ".join([*raw.opening_hours, raw.address, format_phone(raw.phone or ""), raw.email or "", "Espèces"])
    digits = set(re.findall(r"\d+", " ".join(i.answer for i in build_faq(raw, cfg))))
    assert digits <= set(re.findall(r"\d+", known))


def test_format_phone() -> None:
    assert format_phone("+33612345678") == "06 12 34 56 78"
    assert format_phone("+4915112345678") == "+4915112345678"


# --- Hunter / Apify : additionalInfo -------------------------------------------------------------------------------


ADDITIONAL = {
    "Accessibilité": [{"Entrée accessible en fauteuil roulant": True}, {"Parking accessible": False}],
    "Paiements": [{"Cartes de crédit": True}, {"Espèces": True}, {"Chèques": False}],
    "Parking": [{"Parking payant": True}],
    "Services": [{"Livraison": True}],
}


def test_extract_amenities_french_actor_format() -> None:
    assert extract_amenities(ADDITIONAL) == {
        "accessibility": ["Entrée accessible en fauteuil roulant"],
        "payments": ["Cartes de crédit", "Espèces"],
        "parking": ["Parking payant"],
    }


def test_extract_amenities_english_dict_and_garbage() -> None:
    info = {"Payments": {"Credit cards": True, "Cash": False}, "Accessibility": "n/a", "Parking": [None, {"x": "yes"}]}
    assert extract_amenities(info) == {"payments": ["Credit cards"]}
    assert extract_amenities({}) is None and extract_amenities({"Services": [{"Wifi": True}]}) is None
    many = {"Payments": [{f"M{i}": True} for i in range(15)]}
    assert len(extract_amenities(many)["payments"]) == 10  # type: ignore[index]


def test_maps_place_and_raw_business_carry_amenities() -> None:
    item = {"placeId": "p1", "title": "Boulangerie Dupont", "additionalInfo": ADDITIONAL, "city": "Lyon",
            "address": "5 place Bellecour, 69002 Lyon", "postalCode": "69002"}
    place = MapsPlace.from_actor_item(item)
    raw = build_raw_business(place, "boulangerie", {"company_name": "Dupont SAS", "siret": "90000001000018",
                                                    "head_office_address": "5 place Bellecour, 69002 Lyon"})
    assert raw.amenities is not None and raw.amenities.payments == ["Cartes de crédit", "Espèces"]
    bare = build_raw_business(MapsPlace.from_actor_item({**item, "additionalInfo": None}), "boulangerie",
                              {"company_name": "Dupont SAS", "siret": "90000001000018",
                               "head_office_address": "5 place Bellecour, 69002 Lyon"})
    assert bare.amenities is None


# --- Copywriter -----------------------------------------------------------------------------------------------------


def generated(**raw_over: Any) -> dict[str, Any]:
    raw = make_raw(**raw_over)
    return assemble_site_config(raw, _draft(), seed="dupont")


def test_copywriter_adds_faq_before_practical_info_and_never_a_banner() -> None:
    cfg = generated(amenities={"payments": ["Espèces"]})
    assert len(cfg["faq"]) >= 3 and cfg.get("flashBanner") is None
    types = [s["type"] for s in cfg["sections"]]
    assert types[-2:] == ["faq", "practical_info"] and "flash_banner" not in types
    faq = next(s for s in cfg["sections"] if s["type"] == "faq")
    assert faq == next(s for s in assemble_site_config(make_raw(amenities={"payments": ["Espèces"]}), _draft(),
                                                       seed="dupont")["sections"] if s["type"] == "faq")  # déterministe
    SiteConfig.model_validate(cfg)


def test_copywriter_without_enough_facts_has_no_faq_section() -> None:
    cfg = generated(opening_hours=[], phone=None, email="d@x.fr")
    assert "faq" not in cfg and "faq" not in [s["type"] for s in cfg["sections"]]
    SiteConfig.model_validate(cfg)


def test_regeneration_keeps_edited_faq_and_live_banner() -> None:
    new = SiteConfig.model_validate(generated())
    previous = v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:3])
    previous["flashBanner"] = banner()
    previous["sections"].insert(0, FLASH)
    kept = keep_existing_layout(new, previous)
    assert [f.question for f in kept.faq or []] == [q["question"] for q in QA[:3]]
    assert kept.flash_banner is not None and kept.sections is not None and kept.sections[0].type == "flash_banner"


def test_regeneration_drops_expired_banner_and_recomputes_missing_faq() -> None:
    new = SiteConfig.model_validate(generated())
    previous = v2(HDR, HERO, CAT, PRA)
    previous["flashBanner"] = banner(endsOn="2020-01-01")
    previous["sections"].insert(0, FLASH)
    kept = keep_existing_layout(new, previous)
    assert kept.flash_banner is None and "flash_banner" not in [s.type for s in kept.sections or []]
    assert kept.faq == new.faq  # recalculée (pas d'ancienne FAQ)


# --- Concierge : opérations -----------------------------------------------------------------------------------------


def sections_of(cfg: dict[str, Any]) -> list[str]:
    return [s["type"] for s in cfg["sections"]]


def apply_ops(*ops: dict[str, Any], config: dict[str, Any] | None = None) -> tuple[Any, dict[str, Any]]:
    from agents.concierge import apply_stored_operations

    cfg = config or v2()
    built = build(*ops, config=cfg)
    assert not built.fixable_errors and not built.rejected, (built.fixable_errors, built.rejected)
    return built, apply_stored_operations(cfg, built.operations, {}).model_dump(mode="json")


def test_set_flash_banner_adds_content_and_section_first() -> None:
    built, out = apply_ops({"op": "SET_FLASH_BANNER", "text": "Fermé du 5 au 12 août", "kind": "closure",
                            "startsOn": iso(1), "endsOn": iso(8)})
    assert out["flashBanner"] == {"text": "Fermé du 5 au 12 août", "kind": "closure", "startsOn": iso(1),
                                  "endsOn": iso(8)}
    assert sections_of(out)[:3] == ["flash_banner", "header", "hero"]
    assert built.changes[0]["editable"] is True


def test_set_flash_banner_replaces_existing_banner_and_stays_first() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner())
    _, out = apply_ops({"op": "SET_FLASH_BANNER", "text": "Nouveau", "kind": "info", "endsOn": iso(3)}, config=cfg)
    assert sections_of(out).count("flash_banner") == 1 and sections_of(out)[0] == "flash_banner"
    assert out["flashBanner"]["text"] == "Nouveau" and out["flashBanner"]["startsOn"] is None


@pytest.mark.parametrize("fields,fragment", [
    ({"endsOn": "2026-02-30"}, "endsOn"),
    ({"endsOn": "demain"}, "endsOn"),
    ({"endsOn": iso(-1)}, "déjà passée"),
    ({"endsOn": iso(61)}, "60 jours"),
    ({"startsOn": iso(5), "endsOn": iso(2)}, "ends_on"),
    ({"text": "x" * 141, "endsOn": iso(2)}, "text"),
    ({"text": "Voir www.promo.fr", "endsOn": iso(2)}, "lien"),
])
def test_set_flash_banner_rejects_bad_input(fields: dict[str, Any], fragment: str) -> None:
    op = {"op": "SET_FLASH_BANNER", "text": "Congés", "kind": "info", **fields}
    built = build(op, config=v2())
    assert built.fixable_errors and fragment in built.fixable_errors[0] and not built.operations


def test_set_flash_banner_accepts_boundaries() -> None:
    apply_ops({"op": "SET_FLASH_BANNER", "text": "Aujourd'hui", "kind": "info", "endsOn": iso(0)})
    apply_ops({"op": "SET_FLASH_BANNER", "text": "Long", "kind": "info", "endsOn": iso(60)})


def test_set_flash_banner_refused_on_v1_site() -> None:
    built = build({"op": "SET_FLASH_BANNER", "text": "Congés", "kind": "info", "endsOn": iso(2)}, config=make_config())
    assert built.fixable_errors and "ancienne mise en page" in built.fixable_errors[0]


def test_clear_flash_banner() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner())
    _, out = apply_ops({"op": "CLEAR_FLASH_BANNER"}, config=cfg)
    assert out["flashBanner"] is None and "flash_banner" not in sections_of(out)
    assert build({"op": "CLEAR_FLASH_BANNER"}, config=v2()).fixable_errors


def test_add_faq_to_third_question_adds_section() -> None:
    cfg = v2(HDR, HERO, CAT, PRA, faq=QA[:2])
    _, out = apply_ops({"op": "ADD_FAQ", "question": "Livrez-vous ?", "answer": "Oui, dans un rayon de 5 km."},
                       config=cfg)
    assert len(out["faq"]) == 3 and sections_of(out)[-2:] == ["faq", "practical_info"]
    assert out["sections"][-2]["variant"] == "accordion"


def test_update_and_remove_faq_then_reconcile_drops_section() -> None:
    cfg = v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:3])
    built, out = apply_ops({"op": "UPDATE_FAQ", "index": 1, "answer": "Nouvelle réponse."}, config=cfg)
    assert out["faq"][1] == {"question": "Question 1 ?", "answer": "Nouvelle réponse."} and "faq" in sections_of(out)
    built, out = apply_ops({"op": "REMOVE_FAQ", "index": 0}, config=cfg)
    assert len(out["faq"]) == 2 and "faq" not in sections_of(out)
    assert [c["op"] for c in built.changes] == ["REMOVE_FAQ", "RECONCILE_SECTIONS"]


def test_update_faq_splits_question_and_answer_and_rejects_bad_index() -> None:
    cfg = v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:3])
    built, out = apply_ops({"op": "UPDATE_FAQ", "index": 2, "question": "Autre ?", "answer": "Autre."}, config=cfg)
    assert len(built.operations) == 2 and out["faq"][2] == {"question": "Autre ?", "answer": "Autre."}
    assert build({"op": "UPDATE_FAQ", "index": 9, "answer": "x"}, config=cfg).fixable_errors
    assert build({"op": "UPDATE_FAQ", "index": 0}, config=cfg).fixable_errors
    assert build({"op": "REMOVE_FAQ", "index": 3}, config=cfg).fixable_errors


def test_add_faq_limit_of_eight() -> None:
    many = [{"question": f"Q{i} ?", "answer": "R."} for i in range(8)]
    built = build({"op": "ADD_FAQ", "question": "Neuvième ?", "answer": "R."}, config=v2(HDR, HERO, CAT, PRA, faq=many))
    assert built.fixable_errors and "8" in built.fixable_errors[0]


def test_expired_banner_is_cleaned_by_any_edit() -> None:
    cfg = v2(FLASH, HDR, HERO, CAT, PRA, flashBanner=banner(endsOn="2020-01-01"))
    built, out = apply_ops({"op": "SET_HEADLINE", "value": "Pain frais"}, config=cfg)
    assert out["flashBanner"] is None and "flash_banner" not in sections_of(out)
    assert built.changes[-1]["op"] == "RECONCILE_SECTIONS"


def test_add_section_header_goes_after_banner_and_faq_needs_questions() -> None:
    cfg = v2(FLASH, HERO, CAT, PRA, flashBanner=banner())
    _, out = apply_ops({"op": "ADD_SECTION", "sectionType": "header"}, config=cfg)
    assert sections_of(out)[:3] == ["flash_banner", "header", "hero"]
    assert build({"op": "ADD_SECTION", "sectionType": "faq"}, config=v2()).fixable_errors
    _, out = apply_ops({"op": "ADD_SECTION", "sectionType": "faq", "variant": "list"},
                       config=v2(HDR, HERO, CAT, PRA, faq=QA[:3]))
    assert out["sections"][-2] == {"type": "faq", "variant": "list"}


def test_flash_banner_override_replaces_text() -> None:
    from agents.concierge import apply_stored_operations

    built = build({"op": "SET_FLASH_BANNER", "text": "Congés", "kind": "info", "endsOn": iso(3)}, config=v2())
    out = apply_stored_operations(v2(), built.operations, {}, {"0": "Fermé jeudi"}, built.changes)
    assert out.flash_banner is not None and out.flash_banner.text == "Fermé jeudi"


def test_prompt_documents_new_operations_and_today() -> None:
    from agents.concierge import OPERATIONS_JSON_SCHEMA, SYSTEM_BASE, build_prompt
    from tests.test_concierge_layout import build_system_prompt  # noqa: F401

    for name in ("SET_FLASH_BANNER", "CLEAR_FLASH_BANNER", "ADD_FAQ", "UPDATE_FAQ", "REMOVE_FAQ"):
        assert name in SYSTEM_BASE
        assert name in OPERATIONS_JSON_SCHEMA["properties"]["operations"]["items"]["properties"]["op"]["enum"]
    assert "UNIQUEMENT les faits donnés par le CLIENT" in SYSTEM_BASE
    assert f'"date_du_jour": "{iso()}"' in build_prompt(v2(), [], "x")


async def test_concierge_proposal_with_banner_goes_through_llm_flow() -> None:
    op = {"op": "SET_FLASH_BANNER", "text": "Fermé pour congés", "kind": "closure", "startsOn": None,
          "endsOn": iso(10), "value": None, "index": None}
    async with api(ops_reply(op)) as (client, repo, *_):
        repo.businesses[BIZ_ID]["site_config"] = v2()
        resp = await propose(client, "On est fermés jusqu'au " + iso(10))
        assert resp.status_code == 200
        task = next(iter(repo.tasks.values()))
        assert task["payload"]["operations"][0]["op"] == "SET_FLASH_BANNER"


# --- Routes ----------------------------------------------------------------------------------------------------------

HEADERS = {"X-Vitro-Admin": "alex@vitro.test"}


async def put_banner(client: Any, body: Any, slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/flash-banner", json=body, headers=HEADERS)


async def put_faq(client: Any, items: Any, slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/faq", json={"items": items}, headers=HEADERS)


def repo_v2(**extra: Any) -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = v2(**extra)
    return repo


async def test_banner_route_sets_and_clears() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_v2(), revalidated=reval) as (client, repo, *_):
        pending = await repo.create_task({"business_id": BIZ_ID, "agent_name": "CONCIERGE",
                                          "action_type": "EDIT_SITE", "status": "PENDING_APPROVAL", "payload": {}})
        resp = await put_banner(client, {"banner": {"text": "Congés", "kind": "closure", "endsOn": iso(5)}})
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] and data["revalidated"] is True and data["versionId"] in repo.versions
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["flashBanner"] == {"text": "Congés", "kind": "closure", "startsOn": None, "endsOn": iso(5)}
        assert sections_of(saved)[0] == "flash_banner"
        version = repo.versions[data["versionId"]]
        assert (version["source"], version["note"], version["created_by"]) == ("EDIT", "Bandeau (QG)", "alex@vitro.test")
        assert repo.tasks[pending["id"]]["status"] == "REJECTED" and reval == [("dupont", None)]
        SiteConfig.model_validate(saved)
        cleared = await put_banner(client, {"banner": None})
        assert cleared.status_code == 200
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["flashBanner"] is None and "flash_banner" not in sections_of(saved)


@pytest.mark.parametrize("banner_body", [
    {"text": "x", "kind": "info", "endsOn": "2026-02-30"},
    {"text": "x", "kind": "info", "endsOn": "bientôt"},
    {"text": "x", "kind": "info", "endsOn": "2020-01-01"},  # passé : refusé à l'écriture
    {"text": "x", "kind": "info", "startsOn": "2026-01-01", "endsOn": "2026-04-01"},
    {"text": "x" * 141, "kind": "info", "endsOn": "2030-01-01"},
    {"text": "x", "kind": "promo", "endsOn": "2030-01-01"},
    {"text": "x", "kind": "info", "endsOn": "2030-01-01", "extra": 1},
])
async def test_banner_route_rejects_bad_banner_with_422(banner_body: dict[str, Any]) -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
        assert (await put_banner(client, {"banner": banner_body})).status_code == 422
        assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions


async def test_banner_route_rejects_more_than_60_days_from_today() -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        resp = await put_banner(client, {"banner": {"text": "x", "kind": "info", "endsOn": iso(61)}})
        assert resp.status_code == 422 and "60 jours" in resp.json()["detail"] and not repo.versions
        assert (await put_banner(client, {"banner": {"text": "x", "kind": "info", "endsOn": iso(60)}})).status_code == 200


async def test_banner_route_404_409_and_auth() -> None:
    body = {"banner": {"text": "x", "kind": "info", "endsOn": iso(3)}}
    async with api(repo=repo_v2()) as (client, repo, *_):
        assert (await put_banner(client, body, slug="inconnu")).status_code == 404
        assert (await put_banner(client, {})).status_code == 422
        repo.businesses[BIZ_ID]["site_config"] = None
        assert (await put_banner(client, body)).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = v2()
        repo.businesses[BIZ_ID]["status"] = "CHURNED"
        resp = await put_banner(client, body)
        assert resp.status_code == 409 and "CHURNED" in resp.json()["detail"] and not repo.versions
        client.headers.pop("Authorization")
        assert (await put_banner(client, body)).status_code == 401


async def test_banner_route_refuses_v1_site_with_clear_message() -> None:
    async with api() as (client, repo, *_):  # site v1
        before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
        resp = await put_banner(client, {"banner": {"text": "x", "kind": "info", "endsOn": iso(3)}})
        assert resp.status_code == 409 and "v1" in resp.json()["detail"]
        assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions


async def test_faq_route_adds_section_from_three_items() -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        resp = await put_faq(client, QA[:3])
        assert resp.status_code == 200 and set(resp.json()) == {"ok", "versionId", "revalidated"}
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["faq"] == QA[:3] and sections_of(saved)[-2:] == ["faq", "practical_info"]
        assert saved["sections"][-2]["variant"] == "accordion"
        assert repo.versions[resp.json()["versionId"]]["note"] == "FAQ (QG)"
        SiteConfig.model_validate(saved)


async def test_faq_route_keeps_existing_variant_and_drops_section_under_three() -> None:
    cfg_repo = repo_v2()
    cfg_repo.businesses[BIZ_ID]["site_config"] = v2(HDR, HERO, CAT, {"type": "faq", "variant": "list"}, PRA, faq=QA[:3])
    async with api(repo=cfg_repo) as (client, repo, *_):
        assert (await put_faq(client, QA)).status_code == 200
        assert next(s for s in repo.businesses[BIZ_ID]["site_config"]["sections"] if s["type"] == "faq")["variant"] == "list"
        assert (await put_faq(client, QA[:2])).status_code == 200
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["faq"] == QA[:2] and "faq" not in sections_of(saved)
        assert (await put_faq(client, [])).status_code == 200
        assert repo.businesses[BIZ_ID]["site_config"]["faq"] == []


@pytest.mark.parametrize("items", [
    [{"question": "q", "answer": "r"}] * 9,
    [{"question": "", "answer": "r"}],
    [{"question": "q", "answer": "x" * 501}],
    [{"question": "q"}],
    [{"question": "q", "answer": "r", "extra": 1}],
])
async def test_faq_route_malformed_is_422(items: Any) -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        assert (await put_faq(client, items)).status_code == 422 and not repo.versions


async def test_faq_route_404_409_and_auth() -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        assert (await put_faq(client, QA, slug="inconnu")).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = None
        assert (await put_faq(client, QA)).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = v2()
        repo.businesses[BIZ_ID]["status"] = "CHURNED"
        assert (await put_faq(client, QA)).status_code == 409
        client.headers.pop("Authorization")
        assert (await put_faq(client, QA)).status_code == 401


async def test_faq_suggestion_route_is_read_only() -> None:
    async with api(repo=repo_v2()) as (client, repo, *_):
        before = copy.deepcopy(repo.businesses[BIZ_ID])
        resp = await client.get("/businesses/dupont/faq/suggestion", headers=HEADERS)
        assert resp.status_code == 200
        items = resp.json()["items"]
        assert {i["question"] for i in items} >= {"Quels sont vos horaires ?", "Où vous trouver ?"}
        assert all(set(i) == {"question", "answer"} for i in items)
        assert repo.businesses[BIZ_ID] == before and not repo.versions
        assert (await client.get("/businesses/inconnu/faq/suggestion", headers=HEADERS)).status_code == 404
        repo.businesses[BIZ_ID]["raw_data"] = None
        assert (await client.get("/businesses/dupont/faq/suggestion", headers=HEADERS)).status_code == 409
        client.headers.pop("Authorization")
        assert (await client.get("/businesses/dupont/faq/suggestion", headers=HEADERS)).status_code == 401


# --- Concierge : garde-fou chiffres FAQ et modifiable ---------------------------------------------------------------


def faq_build(op: dict[str, Any], request: str, config: dict[str, Any] | None = None) -> Any:
    from agents.concierge import build_operations

    cfg = config or v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:3])
    return build_operations(cfg, [op], [], request)


def test_faq_numbers_must_come_from_client_message_or_site() -> None:
    op = {"op": "ADD_FAQ", "question": "Livrez-vous ?", "answer": "Oui, jusqu'à 37 km pour 9,95 €."}
    refused = faq_build(op, "On livre maintenant, ajoute-le dans la FAQ")
    assert not refused.operations and "chiffres absents" in refused.fixable_errors[0]
    assert "37" in refused.fixable_errors[0] and "95" in refused.fixable_errors[0]
    assert faq_build(op, "On livre jusqu'à 37 km pour 9,95 euros").operations
    site_fact = {"op": "ADD_FAQ", "question": "Où ?", "answer": "Au 5 place Bellecour, Lyon 69002."}
    assert faq_build(site_fact, "ajoute l'adresse").operations  # chiffres déjà dans le site
    assert faq_build({"op": "ADD_FAQ", "question": "Livrez-vous ?", "answer": "Oui, à 8h30."}, "dès 08h30").operations
    assert not faq_build({"op": "UPDATE_FAQ", "index": 0, "answer": "Ouvert 24 h sur 24"}, "change la réponse").operations
    assert faq_build({"op": "ADD_FAQ", "question": "Livrez-vous ?", "answer": "Oui, sur demande."}, "x").operations


def test_faq_changes_are_editable_and_override_works() -> None:
    from agents.concierge import apply_stored_operations

    cfg = v2(HDR, HERO, CAT, FAQ_SEC, PRA, faq=QA[:3])
    built = faq_build({"op": "ADD_FAQ", "question": "Livrez-vous ?", "answer": "Oui."}, "x", cfg)
    assert built.changes[0]["editable"] is True
    out = apply_stored_operations(cfg, built.operations, {}, {"0": "Oui, le samedi."}, built.changes)
    assert out.faq is not None and out.faq[-1].answer == "Oui, le samedi."
    upd = faq_build({"op": "UPDATE_FAQ", "index": 0, "question": "Autre ?"}, "x", cfg)
    assert upd.changes[0]["editable"] is True
    out = apply_stored_operations(cfg, upd.operations, {}, {"0": "Nouvelle ?"}, upd.changes)
    assert out.faq is not None and out.faq[0].question == "Nouvelle ?"
