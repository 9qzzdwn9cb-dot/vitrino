"""Correctifs du 09/12/2026 après la régénération des 3 démos : galerie ajoutée quand elle devient possible,
option de nouvelle mise en page, aucune phrase d'avis recopiée dans les textes du site. Aucun appel externe."""

from __future__ import annotations

from typing import Any

from agents.copywriter import keep_existing_layout, run_copywriter
from core.copy_checks import COPIED_WORDS, REVIEW_COPY, copied_from_reviews, text_issues
from schemas.site_config import SiteConfig
from tests.test_concierge_layout import CAT, GAL, HERO, PRA, v2_config
from tests.test_copy_checks import salon
from tests.test_copywriter import FakeDb, _MemStore, _Router, make_raw

QUOTE = {"type": "quote_request", "variant": "standard"}


def types(cfg: SiteConfig) -> list[str]:
    return [s.type for s in cfg.sections or []]


# --- galerie -------------------------------------------------------------------------------------------------------


def test_regeneration_adds_gallery_when_photos_become_enough() -> None:
    new = SiteConfig.model_validate(v2_config(HERO, CAT, GAL, PRA, photos=4))
    kept = keep_existing_layout(new, v2_config(HERO, CAT, PRA, photos=1))
    assert types(kept) == ["hero", "catalog", "gallery", "practical_info"]


def test_gallery_goes_after_quote_request_when_present() -> None:
    previous = v2_config(HERO, CAT, PRA, photos=0)
    previous["sections"] = [HERO, CAT, QUOTE, PRA]
    kept = keep_existing_layout(SiteConfig.model_validate(v2_config(HERO, CAT, GAL, PRA, photos=3)), previous)
    assert types(kept) == ["hero", "catalog", "quote_request", "gallery", "practical_info"]


def test_gallery_removed_by_founder_is_not_added_back() -> None:
    new = SiteConfig.model_validate(v2_config(HERO, CAT, GAL, PRA, photos=5))
    kept = keep_existing_layout(new, v2_config(HERO, CAT, PRA, photos=3))  # assez de photos avant : choix du QG
    assert "gallery" not in types(kept)


def test_no_gallery_added_when_still_too_few_photos() -> None:
    new = SiteConfig.model_validate(v2_config(HERO, CAT, PRA, photos=2))
    assert "gallery" not in types(keep_existing_layout(new, v2_config(HERO, CAT, PRA, photos=1)))


# --- option de nouvelle mise en page -------------------------------------------------------------------------------


def _previous() -> dict[str, Any]:
    cfg = v2_config(HERO, CAT, PRA, photos=0)
    cfg["archetype"] = "bold-craft"
    cfg["accentColor"] = "#123456"
    cfg["redirects"] = {"/contact": "/#infos"}
    return cfg


async def _regenerate(new_layout: bool) -> dict[str, Any]:
    db = FakeDb(make_raw())
    db.business["site_config"] = _previous()
    await run_copywriter("dupont", db=db, llm=_Router(), store=_MemStore(),  # type: ignore[arg-type]
                         new_layout=new_layout)
    return next(v["site_config"] for t, _, v in db.writes
                if t == "businesses" and isinstance(v, dict) and "site_config" in v)


async def test_regeneration_keeps_layout_by_default() -> None:
    cfg = await _regenerate(new_layout=False)
    assert cfg["archetype"] == "bold-craft" and cfg["accentColor"] == "#123456"


async def test_new_layout_recomputes_style_but_keeps_redirects() -> None:
    cfg = await _regenerate(new_layout=True)
    assert cfg["archetype"] in ("artisanal-warm", "editorial-chic") and cfg.get("accentColor") is None  # photos sans couleur
    assert cfg["redirects"] == {"/contact": "/#infos"}


# --- phrase d'avis recopiée ---------------------------------------------------------------------------------------


def test_copied_review_sentence_is_detected() -> None:
    reviews = ["Super équipe, c’était exactement ce que je voulais, merci !"]
    sub = "Des conseils attentifs : c'était exactement ce que je voulais !"
    assert copied_from_reviews([sub], reviews) == [sub]
    assert copied_from_reviews(["Des conseils attentifs pour un résultat réussi."], reviews) == []
    short = " ".join(["mot"] * (COPIED_WORDS - 1))
    assert copied_from_reviews([short], [short + " fin"]) == []  # moins de 6 mots : pas une recopie
    hours = "Ouvert du lundi au samedi de 9h à 19h"
    assert copied_from_reviews([hours], ["Le salon est ouvert du lundi au samedi de 9h, pratique."]) == []


def test_text_issues_flags_review_copy() -> None:
    copied = "Balayage réussi et conseils au top, merci"  # tiré d'un avis de SALON_REVIEWS
    issues = text_issues(headline="Des balayages lumineux à Villeneuve-d'Ascq", subheadline=copied, other_texts=[],
                         raw=salon(), highlights=[], reviews={})
    assert REVIEW_COPY in {code for code, _ in issues}
