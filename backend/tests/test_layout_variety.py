"""Étape 3 du 09/12/2026 : variété de mise en page. Accent tiré des photos, deux styles par métier, couverture
galerie après la couverture pour un commerce riche en photos."""

from __future__ import annotations

import io

from PIL import Image

from agents.copywriter import assemble_site_config
from agents.site_media import process_image
from core.colors import accent_from_photos, vivid_color
from core.layout import ARCHETYPE_ALTERNATIVES, choose_archetype, choose_sections
from schemas.raw_business import MediaPhoto
from schemas.site_config import SiteConfig
from tests.test_copywriter import _draft, _material, make_raw
from tests.test_layout import site


def photo(i: int, *, quality: int = 4, color: str | None = None) -> MediaPhoto:
    return MediaPhoto(url=f"https://s.test/site{i}.webp", source="SITE", source_url=f"https://o.test/{i}.jpg",
                      width=800, height=600, quality=quality, kind="vitrine", alt=f"Photo {i}", color=color)


def striped(colour: tuple[int, int, int], share: float) -> Image.Image:
    """Image grise avec une bande de ``colour`` couvrant ``share`` de la surface (et un peu de bruit)."""
    image = Image.new("RGB", (200, 200), (128, 128, 128))
    band = int(200 * share)
    image.paste(colour, (0, 0, 200, band))
    for x in range(0, 200, 7):
        image.putpixel((x, 199), (20, 20, 20))
    return image


# --- couleur ----------------------------------------------------------------------------------------------------------


def test_vivid_color_finds_dominant_hue_and_ignores_neutral_photos() -> None:
    green = vivid_color(striped((40, 140, 70), 0.5))
    assert green is not None
    r, g, b = (int(green[i:i + 2], 16) for i in (1, 3, 5))
    assert g > r and g > b
    assert vivid_color(striped((40, 140, 70), 0.02)) is None  # presque toute grise : neutre
    assert vivid_color(Image.new("RGB", (100, 100), (250, 250, 250))) is None  # blanc


def test_process_image_records_the_photo_color() -> None:
    buf = io.BytesIO()
    striped((200, 60, 30), 0.6).save(buf, format="PNG")
    image = process_image(buf.getvalue(), min_side=100, min_long_side=100)
    assert image.color is not None and image.color.startswith("#") and len(image.color) == 7


def test_accent_prefers_cover_then_gallery() -> None:
    assert accent_from_photos(["#aa0000", "#00aa00"]) == "#aa0000"
    assert accent_from_photos([None, None, "#00aa00"]) == "#00aa00"
    assert accent_from_photos([None]) is None


def test_assemble_sets_accent_from_photos_only_when_known() -> None:
    material = _material(photos=[photo(0, color="#2e7d4f"), photo(1), photo(2)])
    cfg = assemble_site_config(make_raw(material=material), _draft(), seed="dupont")
    assert cfg["accentColor"] == "#2e7d4f"
    SiteConfig.model_validate(cfg)
    no_color = assemble_site_config(make_raw(material=_material()), _draft(), seed="dupont")
    assert "accentColor" not in no_color  # anciennes photos sans couleur : accent = couleur du thème


# --- style par métier -------------------------------------------------------------------------------------------------


def test_two_styles_per_trade_stable_per_business() -> None:
    seeds = [f"commerce-{i}" for i in range(40)]
    for niche, base in (("coiffeur", "editorial-chic"), ("boulangerie", "artisanal-warm"), ("restaurant", "modern-bistro")):
        drawn = {choose_archetype(niche, s) for s in seeds}
        assert drawn == set(ARCHETYPE_ALTERNATIVES[base])  # les deux styles sortent
        assert all(choose_archetype(niche, s) == choose_archetype(niche, s) for s in seeds)  # stable
    assert {choose_archetype("ostéopathe", s) for s in seeds} == {"clinical-calm"}
    assert {choose_archetype("plombier", s) for s in seeds} == {"bold-craft"}
    assert {choose_archetype("Barbier", s) for s in seeds} == {"modern-bistro"}  # toujours fond sombre


# --- couverture et galerie --------------------------------------------------------------------------------------------



def test_real_cover_photo_is_always_shown_even_at_three_out_of_five() -> None:
    material = _material(photos=[photo(i, quality=3) for i in range(3)])  # la meilleure photo est à 3/5
    assembled = assemble_site_config(make_raw(material=material), _draft(), seed="dupont")
    assert next(s for s in assembled["sections"] if s["type"] == "hero")["variant"] != "compact-typographic"


def test_gallery_after_cover_only_for_photo_rich_businesses() -> None:
    seeds = [f"s{i}" for i in range(30)]

    def gallery_index(photos: int, seed: str) -> int:
        kinds = [s.type for s in choose_sections(site(photos=photos), "artisanal-warm", seed)]
        return kinds.index("gallery")

    rich = {gallery_index(6, s) for s in seeds}
    assert 2 in rich and len(rich) == 2  # juste après la couverture pour certains, plus bas pour d'autres
    assert all(gallery_index(5, s) > 2 for s in seeds)  # moins de 6 photos : jamais en tête
    for s in seeds:
        SiteConfig.model_validate({**site(photos=6), "archetype": "artisanal-warm",
                                   "sections": [x.model_dump(mode="json")
                                                for x in choose_sections(site(photos=6), "artisanal-warm", s)]})
