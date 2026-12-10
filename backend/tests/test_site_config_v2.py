"""Contrat site_config v2 : archetype, accent_color, sections (rétrocompatible avec la v1)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from schemas.site_config import SiteConfig, default_sections
from tests.test_site_config import VALID

FIXTURE = Path(__file__).parent / "fixtures" / "site_config_v2_example.json"
IMG = "https://img.example.com/{}.webp"


def v2_data() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def mutate(**changes: Any) -> dict[str, Any]:
    data = v2_data()
    data.update(changes)
    return data


def sections(*pairs: tuple[str, str]) -> list[dict[str, str]]:
    return [{"type": t, "variant": v} for t, v in pairs]


HERO = ("hero", "split-image")
CATALOG = ("catalog", "price-list")
PRACTICAL = ("practical_info", "standard")


def test_v1_unchanged() -> None:
    config = SiteConfig.model_validate(VALID)
    assert config.archetype is None and config.accent_color is None and config.sections is None
    assert config.model_dump(exclude_none=True) == {**VALID, "gallery": []}


def test_full_v2_valid_and_round_trips_in_camel_case() -> None:
    data = v2_data()
    config = SiteConfig.model_validate(data)
    assert config.archetype == "artisanal-warm"
    dumped = config.model_dump(mode="json", exclude_none=True)
    assert dumped["accentColor"] == data["accentColor"]
    assert dumped["sections"] == data["sections"]
    assert SiteConfig.model_validate_json(config.model_dump_json()) == config


def test_archetype_without_sections_is_allowed() -> None:
    config = SiteConfig.model_validate({**VALID, "archetype": "clinical-calm", "accentColor": "#00AA88"})
    assert config.sections is None


@pytest.mark.parametrize(
    "bad",
    [
        {"archetype": "unknown"},
        {"accentColor": "red"},
        {"extraField": 1},
    ],
)
def test_invalid_top_level_v2_fields(bad: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate({**VALID, **bad})


def test_unknown_discriminator_and_variant_and_extra_rejected() -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(mutate(sections=sections(HERO, CATALOG, PRACTICAL, ("footer", "x"))))
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(mutate(sections=sections(("hero", "nope"), CATALOG, PRACTICAL)))
    extra = sections(HERO, CATALOG, PRACTICAL)
    extra[0]["foo"] = "bar"
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(mutate(sections=extra))


def reject(data: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        SiteConfig.model_validate(data)


def test_rule1_empty_too_many_duplicates() -> None:
    reject(mutate(sections=[]), "ne peut pas être vide")
    many = sections(("header", "minimal-sticky"), HERO, CATALOG, ("gallery", "masonry-grid"),
                    ("testimonials", "carousel"), PRACTICAL)
    many += [{"type": "hero", "variant": "split-image"}] * 5
    reject(mutate(sections=many), "10 sections au maximum")
    reject(mutate(sections=sections(HERO, CATALOG, ("catalog", "photo-cards"), PRACTICAL)), "doublon")


@pytest.mark.parametrize("missing", ["hero", "catalog", "practical_info"])
def test_rule2_required_sections(missing: str) -> None:
    kept = [s for s in sections(HERO, CATALOG, PRACTICAL) if s["type"] != missing]
    reject(mutate(sections=kept), "obligatoire")


def test_rule3_header_and_hero_order() -> None:
    reject(mutate(sections=sections(HERO, ("header", "minimal-sticky"), CATALOG, PRACTICAL)), "header doit être en 1re")
    reject(mutate(sections=sections(("header", "minimal-sticky"), CATALOG, HERO, PRACTICAL)), "hero doit venir juste")
    reject(mutate(sections=sections(CATALOG, HERO, PRACTICAL)), "hero doit venir juste")
    SiteConfig.model_validate(mutate(sections=sections(("header", "top-bar-status"), HERO, CATALOG, PRACTICAL)))


def test_rule4_gallery_minimums() -> None:
    few = [{"url": IMG.format(i), "alt": f"p{i}"} for i in range(2)]
    reject(mutate(gallery=few, sections=sections(HERO, CATALOG, ("gallery", "masonry-grid"), PRACTICAL)),
           "au moins 3 photos")
    three = [{"url": IMG.format(i), "alt": f"p{i}"} for i in range(3)]
    secs = sections(HERO, CATALOG, ("gallery", "before-after"), PRACTICAL)
    reject(mutate(gallery=three, sections=secs), "au moins 4 photos")
    four = three + [{"url": IMG.format(9), "alt": "p9"}]
    SiteConfig.model_validate(mutate(gallery=four, sections=secs))


def test_rule5_testimonials_need_reviews() -> None:
    data = v2_data()
    data["socialProof"]["featuredReviews"] = []
    data["sections"] = sections(HERO, CATALOG, ("testimonials", "carousel"), PRACTICAL)
    reject(data, "témoignages")


def test_rule6_sections_require_archetype() -> None:
    data = v2_data()
    del data["archetype"]
    reject(data, "exige un archetype")


def test_rule7_photo_cards_need_three_images() -> None:
    data = v2_data()
    data["sections"] = sections(HERO, ("catalog", "photo-cards"), PRACTICAL)
    for item in data["servicesOrMenu"]:
        item.pop("image", None)
    data["servicesOrMenu"][0]["image"] = IMG.format("a")
    reject(data, "photo-cards")
    data["servicesOrMenu"] = [{"name": f"S{i}", "image": IMG.format(i)} for i in range(3)]
    SiteConfig.model_validate(data)


def test_default_sections_matches_v1_order() -> None:
    config = SiteConfig.model_validate(VALID)
    assert [(s.type, s.variant) for s in default_sections(config)] == [
        ("hero", "split-image"), ("catalog", "price-list"), ("testimonials", "cards-grid"),
        ("practical_info", "standard"),
    ]
    data = copy.deepcopy(VALID)
    data["gallery"] = [{"url": IMG.format(i), "alt": f"p{i}"} for i in range(3)]
    data["socialProof"]["featuredReviews"] = []
    types = [s.type for s in default_sections(SiteConfig.model_validate(data))]
    assert types == ["hero", "catalog", "gallery", "practical_info"]


def test_default_sections_are_valid_with_an_archetype() -> None:
    data = copy.deepcopy(VALID)
    data["gallery"] = [{"url": IMG.format(i), "alt": f"p{i}"} for i in range(3)]
    config = SiteConfig.model_validate(data)
    data["archetype"] = "bold-craft"
    data["sections"] = [s.model_dump(mode="json") for s in default_sections(config)]
    SiteConfig.model_validate(data)
