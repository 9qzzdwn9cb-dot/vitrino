"""Mise en page v2 : archétype, choix des sections, réconciliation, Copywriter et migration (logique pure)."""

from __future__ import annotations

import copy
import itertools
from typing import Any

import pytest

from agents.copywriter import FALLBACK_HERO_IMAGES, DEFAULT_HERO_IMAGE, assemble_site_config, keep_existing_layout
from core.layout import archetype_for_niche, catalog_variant, choose_sections, has_real_hero_image, pick, reconcile_sections
from schemas.site_config import SiteConfig
from scripts.migrate_v2 import SkippedSite, format_plan, needs_migration, plan_layout
from tests.test_concierge import HERO, make_config
from tests.test_copywriter import _draft, _material, make_raw

IMG = "https://img.example.com/{}.webp"
UNSPLASH = "https://images.unsplash.com/photo-1?w=1600"


def site(*, photos: int = 0, reviews: int = 0, review_count: int = 10, prices: bool = True, images: int = 0,
         hero: str = HERO) -> dict[str, Any]:
    cfg = make_config()
    cfg["hero"]["heroImage"] = hero
    cfg["gallery"] = [{"url": IMG.format(f"g{i}"), "alt": f"Photo {i}"} for i in range(photos)]
    cfg["socialProof"]["featuredReviews"] = [{"author": f"A{i}", "text": f"Très bien {i}"} for i in range(reviews)]
    cfg["socialProof"]["reviewCount"] = review_count
    items = [{"name": f"Produit {i}", "price": "5 €" if prices else None, "description": None,
              "image": IMG.format(f"p{i}") if i < images else None} for i in range(4)]
    cfg["servicesOrMenu"] = items
    return cfg


def types(sections: list[Any]) -> list[str]:
    return [s.type for s in sections]


# --- archétype ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("niche,expected", [
    ("boulangerie", "artisanal-warm"), ("Pâtisserie", "artisanal-warm"), ("fleuriste", "artisanal-warm"),
    ("épicerie fine", "artisanal-warm"), ("Traiteur", "artisanal-warm"),
    ("coiffeur", "editorial-chic"), ("salon de coiffure", "editorial-chic"), ("Institut de beauté", "editorial-chic"),
    ("esthéticienne", "editorial-chic"), ("barbier", "editorial-chic"),
    ("ostéopathe", "clinical-calm"), ("kinésithérapeute", "clinical-calm"), ("kiné", "clinical-calm"),
    ("orthophoniste", "clinical-calm"), ("Infirmiers", "clinical-calm"),
    ("plombier", "bold-craft"), ("Électricien", "bold-craft"), ("garage", "bold-craft"), ("artisan", "bold-craft"),
    ("restaurant", "modern-bistro"), ("bar à vins", "modern-bistro"), ("café", "modern-bistro"),
    ("crêperie", "modern-bistro"), ("pizzeria", "modern-bistro"),
    ("artisan boulanger", "artisanal-warm"),  # « artisan » est générique : le métier précis l'emporte
    ("barbier", "editorial-chic"),  # « bar » ne doit pas matcher « barbier »
    ("", "artisanal-warm"), ("cordonnier", "artisanal-warm"),
])
def test_archetype_for_niche(niche: str, expected: str) -> None:
    assert archetype_for_niche(niche) == expected


# --- choix des sections ------------------------------------------------------------------------------------------


def test_minimal_site_has_header_hero_catalog_practical() -> None:
    sections = choose_sections(site(), "artisanal-warm", "s")
    assert types(sections) == ["header", "hero", "catalog", "practical_info"]


def test_catalog_rules() -> None:
    assert choose_sections(site(prices=False), "artisanal-warm", "s")[2].variant == "service-pillars"
    assert choose_sections(site(images=3), "artisanal-warm", "s")[2].variant == "photo-cards"
    assert choose_sections(site(images=2), "artisanal-warm", "s")[2].variant == "price-list"


def test_gallery_needs_three_photos_and_is_never_before_after() -> None:
    assert "gallery" not in types(choose_sections(site(photos=2), "artisanal-warm", "s"))
    for seed in map(str, range(40)):
        gallery = next(s for s in choose_sections(site(photos=12), "artisanal-warm", seed) if s.type == "gallery")
        assert gallery.variant in ("carousel-swipe", "masonry-grid")


def test_testimonials_position_depends_on_review_count() -> None:
    assert "testimonials" not in types(choose_sections(site(), "artisanal-warm", "s"))
    many = types(choose_sections(site(reviews=2, review_count=81), "artisanal-warm", "s"))
    assert many == ["header", "hero", "testimonials", "catalog", "practical_info"]
    few = types(choose_sections(site(reviews=2, review_count=80, photos=3), "artisanal-warm", "s"))
    assert few == ["header", "hero", "catalog", "gallery", "testimonials", "practical_info"]


def test_hero_variant_needs_a_real_photo() -> None:
    for seed in map(str, range(30)):
        assert choose_sections(site(hero=UNSPLASH), "artisanal-warm", seed)[1].variant == "compact-typographic"
        assert choose_sections(site(), "artisanal-warm", seed)[1].variant in ("split-image", "full-bleed-overlay")


def test_copywriter_fallback_images_are_recognised_as_fallback() -> None:
    for url in (*FALLBACK_HERO_IMAGES.values(), DEFAULT_HERO_IMAGE):
        assert not has_real_hero_image(url)
    assert has_real_hero_image(HERO) and has_real_hero_image("https://lh3.googleusercontent.com/p.jpg")


def test_draw_is_deterministic_and_varies_with_seed() -> None:
    cfg = site(photos=5, reviews=2)
    assert choose_sections(cfg, "artisanal-warm", "dupont") == choose_sections(cfg, "artisanal-warm", "dupont")
    assert pick("a", "header", ("x", "y", "z")) == pick("a", "header", ("x", "y", "z"))
    seen = {tuple(s.variant for s in choose_sections(cfg, "artisanal-warm", f"slug-{i}")) for i in range(40)}
    assert len(seen) > 5  # des sites différents n'ont pas la même mise en page


def test_every_choice_validates_against_the_schema() -> None:
    combos = itertools.product((0, 2, 3, 12), (0, 1, 3), (10, 200), (True, False), (0, 2, 4), (HERO, UNSPLASH))
    for photos, reviews, count, prices, images, hero in combos:
        cfg = site(photos=photos, reviews=reviews, review_count=count, prices=prices, images=images, hero=hero)
        for seed in ("a", "boulangerie-lyon", "z9"):
            sections = choose_sections(cfg, "bold-craft", seed)
            SiteConfig.model_validate({**cfg, "archetype": "bold-craft",
                                       "sections": [s.model_dump(mode="json") for s in sections]})
    model = SiteConfig.model_validate(site(photos=3))
    assert choose_sections(model, "bold-craft", "x") == choose_sections(site(photos=3), "bold-craft", "x")


# --- réconciliation ----------------------------------------------------------------------------------------------


def v2(cfg: dict[str, Any], *pairs: tuple[str, str]) -> dict[str, Any]:
    cfg["archetype"] = "artisanal-warm"
    cfg["sections"] = [{"type": t, "variant": v} for t, v in pairs]
    return cfg


BASE = (("hero", "split-image"), ("catalog", "price-list"), ("practical_info", "standard"))


def test_reconcile_noop_on_v1_and_valid_sites() -> None:
    cfg = site()
    assert reconcile_sections(cfg) == (cfg, [])
    ok = v2(site(photos=3, reviews=1), BASE[0], BASE[1], ("gallery", "masonry-grid"), ("testimonials", "cards-grid"),
            BASE[2])
    assert reconcile_sections(ok) == (ok, [])


def test_reconcile_removes_invalid_sections_and_reports_in_french() -> None:
    cfg = v2(site(photos=2), BASE[0], BASE[1], ("gallery", "masonry-grid"), ("testimonials", "cards-grid"), BASE[2])
    before = copy.deepcopy(cfg)
    out, messages = reconcile_sections(cfg)
    assert cfg == before  # entrée intacte
    assert [s["type"] for s in out["sections"]] == ["hero", "catalog", "practical_info"]
    assert len(messages) == 2 and "Galerie" in messages[0] and "Témoignages" in messages[1]
    SiteConfig.model_validate(out)


def test_reconcile_before_after_and_photo_cards_fall_back() -> None:
    cfg = v2(site(photos=3, images=2), BASE[0], ("catalog", "photo-cards"), ("gallery", "before-after"), BASE[2])
    out, messages = reconcile_sections(cfg)
    assert [s["variant"] for s in out["sections"]] == ["split-image", "price-list", "masonry-grid", "standard"]
    assert len(messages) == 2
    SiteConfig.model_validate(out)
    unpriced = v2(site(prices=False, images=1), BASE[0], ("catalog", "photo-cards"), BASE[2])
    assert reconcile_sections(unpriced)[0]["sections"][1]["variant"] == "service-pillars"


# --- Copywriter --------------------------------------------------------------------------------------------------


def test_assemble_produces_v2_with_niche_archetype_and_seeded_sections() -> None:
    raw = make_raw(material=_material())
    cfg = assemble_site_config(raw, _draft(), seed="dupont")
    # Deux styles possibles par métier depuis le 09/12/2026 (tableau validé par le fondateur).
    assert cfg["archetype"] in ("artisanal-warm", "editorial-chic") and cfg["sections"][-1]["type"] == "practical_info"
    assert cfg == assemble_site_config(raw, _draft(), seed="dupont")  # reproductible
    SiteConfig.model_validate(cfg)
    assert assemble_site_config(make_raw(niche="restaurant"), _draft(), seed="x")["archetype"] in (
        "modern-bistro", "artisanal-warm")
    SiteConfig.model_validate(assemble_site_config(make_raw(niche="restaurant", photos=[]), _draft()))  # sans seed


def test_regeneration_keeps_archetype_accent_and_sections_then_reconciles() -> None:
    new = SiteConfig.model_validate(assemble_site_config(make_raw(), _draft(), seed="dupont"))
    previous = copy.deepcopy(site(photos=3, reviews=1))
    previous["archetype"] = "clinical-calm"
    previous["accentColor"] = "#112233"
    previous["sections"] = [{"type": "header", "variant": "top-bar-status"}, {"type": "hero", "variant": "compact-typographic"},
                            {"type": "catalog", "variant": "service-pillars"}, {"type": "gallery", "variant": "before-after"},
                            {"type": "practical_info", "variant": "standard"}]
    kept = keep_existing_layout(new, previous)
    assert kept.archetype == "clinical-calm" and kept.accent_color == "#112233"
    assert [s.type for s in kept.sections or []] == ["header", "hero", "catalog", "practical_info"]  # galerie : 0 photo
    assert kept.hero.headline == new.hero.headline  # le contenu est le nouveau
    assert keep_existing_layout(new, None) is new and keep_existing_layout(new, site()) is new  # v1 : inchangé


# --- migration (logique pure) ------------------------------------------------------------------------------------


def row(**kw: Any) -> dict[str, Any]:
    base = {"id": "1", "slug": "dupont", "status": "TRIAL", "site_config": site(photos=3),
            "raw_data": {"niche": "coiffeur"}}
    base.update(kw)
    return base


def test_needs_migration() -> None:
    assert needs_migration(row())
    assert not needs_migration(row(site_config=None))
    assert not needs_migration(row(site_config=v2(site(), *BASE)))
    assert not needs_migration(row(status="CHURNED"))


def test_plan_layout_uses_niche_and_slug_seed() -> None:
    plan = plan_layout(row())
    assert plan.archetype == "editorial-chic" and plan.slug == "dupont"
    assert plan == plan_layout(row())
    SiteConfig.model_validate({**site(photos=3), "archetype": plan.archetype, "sections": plan.sections})
    assert "dupont | coiffeur | editorial-chic | header:" in format_plan(plan)
    assert plan_layout(row(raw_data=None)).archetype == "artisanal-warm"


def test_plan_layout_skips_invalid_site() -> None:
    broken = site()
    broken["hero"]["ctaLink"] = "pas un lien"
    with pytest.raises(SkippedSite):
        plan_layout(row(site_config=broken))



def test_regeneration_recomputes_catalog_when_prices_appear() -> None:
    """Étape 27 : catégories sans prix -> vrais produits avec prix : l'affichage du catalogue est recalculé."""
    new = SiteConfig.model_validate(assemble_site_config(make_raw(), _draft(), seed="dupont"))
    assert any(item.price for item in new.services_or_menu)
    sections = [{"type": "header", "variant": "top-bar-status"}, {"type": "hero", "variant": "compact-typographic"},
                {"type": "catalog", "variant": "service-pillars"}, {"type": "practical_info", "variant": "standard"}]
    for had_prices, expected in ((False, catalog_variant(new)), (True, "service-pillars")):
        previous = copy.deepcopy(site(prices=had_prices))
        previous["archetype"] = "clinical-calm"
        previous["sections"] = copy.deepcopy(sections)
        kept = keep_existing_layout(new, previous)
        catalog = next(s for s in kept.sections or [] if s.type == "catalog")
        assert catalog.variant == expected  # avec des prix déjà présents : le choix précédent (QG) est conservé
