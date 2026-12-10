"""Compositions de page (salon-nuancier, salon-quartier) et extraits « ce que les clients répètent »."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from pydantic import ValidationError

from agents.copywriter import CopyDraft, assemble_site_config, generate_site_config, keep_existing_layout
from core.layout import choose_composition
from schemas.site_config import MAX_HIGHLIGHT_CHARS, SiteConfig
from tests.test_concierge import BIZ_ID, api, build, configure_secret  # noqa: F401
from tests.test_concierge_layout import BODY, CAT, GAL, HERO, PRA, TES, HDR, put, repo_with_site, v2_config
from tests.test_copywriter import PROFILE, FakeLlm, make_draft, make_raw

REVIEWS = [
    {"author": "Alice", "text": "Un balayage magnifique, coloriste très à l'écoute, je recommande ce salon.", "rating": 5},
    {"author": "Bob", "text": "Super balayage naturel, équipe à l'écoute et souriante, merci beaucoup.", "rating": 5},
    {"author": "Chloé", "text": "Salon propre, coupe parfaite, Karine est adorable et très professionnelle.", "rating": 5},
    {"author": "David", "text": "Coupe soignée, Karine prend le temps, ambiance détendue dans le salon.", "rating": 5},
]


def hair_raw(**overrides: Any) -> Any:
    return make_raw(niche="coiffeur", name="Salon Lumière", reviews=REVIEWS, **overrides)


def hair_draft(*highlights: tuple[str, list[int]]) -> CopyDraft:
    items = [{"quote": q, "reviewIds": ids} for q, ids in highlights]
    return CopyDraft.model_validate_json(make_draft(highlights=items, featuredReviewIds=[0, 1]))


def good_site(**extra: Any) -> dict[str, Any]:
    cfg = v2_config()
    cfg.update(extra)
    return cfg


# --- schéma -------------------------------------------------------------------------------------------------------


def test_schema_accepts_composition_and_highlights_camelcase() -> None:
    cfg = SiteConfig.model_validate(good_site(composition="salon-quartier", highlights=["balayage naturel", "à l'écoute"]))
    dumped = cfg.model_dump(mode="json", by_alias=True)
    assert dumped["composition"] == "salon-quartier" and dumped["highlights"] == ["balayage naturel", "à l'écoute"]


@pytest.mark.parametrize("bad", [
    {"composition": "inconnue"},
    {"highlights": ["x" * (MAX_HIGHLIGHT_CHARS + 1)]},
    {"highlights": ["ab"]},
    {"highlights": ["très bien", "Très bien"]},
    {"highlights": ["un", "deux", "trois", "quatre"]},
    {"highlights": ["un « test »"]},
    {"highlights": ['un "test"']},
])
def test_schema_rejects_invalid(bad: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(good_site(**{**bad, **({"highlights": ["un autre", "deux", "trois", "quatre"]}
                                                          if bad.get("highlights") == ["un", "deux", "trois", "quatre"]
                                                          else {})}))


def test_composition_requires_archetype() -> None:
    cfg = good_site(composition="salon-nuancier")
    del cfg["archetype"]
    del cfg["sections"]
    with pytest.raises(ValidationError, match="composition exige un archetype"):
        SiteConfig.model_validate(cfg)


# --- choose_composition -------------------------------------------------------------------------------------------


def test_choose_composition_hairdresser_is_stable_and_varied() -> None:
    assert choose_composition("coiffeur", "a") == choose_composition("coiffeur", "a")
    seen = {choose_composition("Coiffeuse", f"slug-{i}") for i in range(30)}
    assert seen == {"salon-nuancier", "salon-quartier"}
    assert choose_composition("salon de coiffure", "x") in ("salon-nuancier", "salon-quartier")


def test_choose_composition_barber_and_others() -> None:
    assert choose_composition("barbier", "x") is None
    assert choose_composition("coiffeur barbier", "x") is None
    assert choose_composition("Institut de beauté", "x") == "salon-quartier"
    assert choose_composition("onglerie", "x") == "salon-quartier"
    assert choose_composition("esthéticienne", "x") == "salon-quartier"
    assert choose_composition("fromagerie", "x") is None


# --- assemble -----------------------------------------------------------------------------------------------------


def test_assemble_hairdresser_has_composition_and_valid_config() -> None:
    cfg = assemble_site_config(hair_raw(), hair_draft(), "salon-a")
    assert cfg["composition"] in ("salon-nuancier", "salon-quartier")
    SiteConfig.model_validate(cfg)
    assert "composition" not in assemble_site_config(make_raw(niche="fromagerie"), hair_draft(), "boulange")


def test_assemble_highlights_filtered() -> None:
    draft = hair_draft(
        ("balayage magnifique", [0, 1]),
        ("balayage naturel", [0, 1]),
        ("balayage magnifique, coloriste très à l'écoute", [0, 1]),  # trop long (> 40 car., > 5 mots) : rejeté
        ("Karine", [2, 3]),  # prénom
    )
    cfg = assemble_site_config(hair_raw(), draft, "s")
    assert cfg["highlights"] == ["balayage magnifique", "balayage naturel"]
    SiteConfig.model_validate(cfg)


def test_assemble_highlights_too_long_or_name_rejected_and_field_omitted_under_two() -> None:
    draft = hair_draft(("balayage magnifique", [0, 1]), ("Karine prend le temps", [3, 2]))
    cfg = assemble_site_config(hair_raw(), draft, "s")
    assert "highlights" not in cfg  # un seul extrait publiable : champ omis
    assert "highlights" not in assemble_site_config(hair_raw(), hair_draft(), "s")


def test_assemble_highlights_stored_even_without_composition() -> None:
    raw = make_raw(niche="fromagerie", name="Pains", reviews=REVIEWS)
    cfg = assemble_site_config(raw, hair_draft(("balayage magnifique", [0, 1]), ("balayage naturel", [0, 1])), "s")
    assert "composition" not in cfg and cfg["highlights"] == ["balayage magnifique", "balayage naturel"]


def test_publishable_highlights_strips_edge_quotes_dedups_and_caps() -> None:
    from core.copy_checks import publishable_highlights

    out = publishable_highlights(
        ["« balayage  naturel »", '"Balayage naturel"', "'très doux'", "a b c d e f", "un", "x" * 41, "quatre", "cinq mots ici ok non"],
        {"karine"}, max_items=3, max_chars=40, max_words=5,
    )
    assert out == ["balayage naturel", "très doux", "quatre"]
    assert publishable_highlights(["Karine adore"], {"karine"}, max_items=3, max_chars=40, max_words=5) == []


async def test_generate_logs_no_highlight_text(caplog: pytest.LogCaptureFixture) -> None:
    draft = make_draft(highlights=[{"quote": "balayage magnifique", "reviewIds": [0, 1]},
                                   {"quote": "balayage naturel", "reviewIds": [0, 1]}], featuredReviewIds=[0, 1])
    with caplog.at_level("DEBUG"):
        await generate_site_config(hair_raw(), FakeLlm(draft, draft), PROFILE)
    assert "magnifique" not in caplog.text and "naturel" not in caplog.text


# --- keep_existing_layout -----------------------------------------------------------------------------------------


def test_keep_existing_layout_keeps_previous_composition_and_new_highlights() -> None:
    new = SiteConfig.model_validate(assemble_site_config(hair_raw(), hair_draft(("balayage magnifique", [0, 1]),
                                                                                  ("balayage naturel", [0, 1])), "s"))
    previous = copy.deepcopy(v2_config(HERO, CAT, PRA))
    previous["composition"] = "salon-nuancier" if new.composition != "salon-nuancier" else "salon-quartier"
    previous["highlights"] = ["ancien un", "ancien deux"]
    kept = keep_existing_layout(new, previous)
    assert kept.composition == previous["composition"]
    assert kept.highlights == ["balayage magnifique", "balayage naturel"]


def test_keep_existing_layout_without_previous_composition_adds_none() -> None:
    new = SiteConfig.model_validate(assemble_site_config(hair_raw(), hair_draft(), "s"))
    assert new.composition is not None
    kept = keep_existing_layout(new, v2_config(HERO, CAT, PRA))
    assert kept.composition is None


def test_new_layout_keeps_computed_composition_through_keep_redirects() -> None:
    from agents.copywriter import _keep_redirects

    new = SiteConfig.model_validate(assemble_site_config(hair_raw(), hair_draft(), "s"))
    kept = _keep_redirects(new, {"redirects": {"/ancien": "/"}})
    assert kept.composition == new.composition and kept.redirects == {"/ancien": "/"}


# --- PUT layout ---------------------------------------------------------------------------------------------------


async def test_put_layout_composition_absent_null_value() -> None:
    repo = repo_with_site()
    repo.businesses[BIZ_ID]["site_config"]["composition"] = "salon-nuancier"
    async with api(repo=repo) as (client, repo, *_):
        saved = lambda: repo.businesses[BIZ_ID]["site_config"]  # noqa: E731
        assert (await put(client, BODY)).status_code == 200
        assert saved()["composition"] == "salon-nuancier"  # absent : inchangée
        assert (await put(client, {**BODY, "composition": "salon-quartier"})).status_code == 200
        assert saved()["composition"] == "salon-quartier"
        assert (await put(client, {**BODY, "composition": None})).status_code == 200
        assert saved().get("composition") is None
        assert (await put(client, {**BODY, "composition": "nope"})).status_code == 422


# --- Concierge : ne touche ni composition ni highlights ----------------------------------------------------------


def test_concierge_edit_preserves_composition_and_highlights() -> None:
    from agents.concierge import apply_stored_operations

    cfg = good_site(composition="salon-quartier", highlights=["balayage magnifique", "balayage naturel"])
    out = build({"op": "SET_HEADLINE", "value": "Nouveau titre"}, config=cfg)
    assert not out.fixable_errors and not out.rejected
    dumped = apply_stored_operations(cfg, out.operations, out.photos).model_dump(mode="json")
    assert dumped["composition"] == "salon-quartier" and dumped["highlights"] == ["balayage magnifique", "balayage naturel"]


def test_displayed_highlights_accept_common_qualities_repeated_in_two_reviews() -> None:
    from core.copy_checks import verified_highlights

    reviews = {
        0: "Accueil sympathique et coupe réussie, à un tarif raisonnable.",
        1: "Toujours un accueil sympathique, équipe à l'écoute.",
        2: "Équipe très pro et à l'écoute.",
        3: "Prix très attractifs.",
    }
    highlights = [("accueil sympathique", [0, 1]), ("à l'écoute", [1, 2]), ("Prix très attractifs", [3])]
    # Pour le titre, ces mots passe-partout ne comptent pas.
    assert verified_highlights(highlights, reviews) == []
    # Pour l'affichage, ils comptent, mais toujours mot pour mot et repris dans 2 avis (le 3e n'est cité qu'une fois).
    assert verified_highlights(highlights, reviews, allow_generic=True) == ["accueil sympathique", "à l'écoute"]


def test_bakery_gets_one_of_two_bakery_compositions_stable_per_business() -> None:
    from core.layout import BAKERY_COMPOSITIONS

    for niche in ("boulangerie", "Boulangerie pâtisserie", "pâtissier", "boulanger"):
        assert choose_composition(niche, "boulangerie-demo") in BAKERY_COMPOSITIONS
        assert choose_composition(niche, "boulangerie-demo") == choose_composition(niche, "boulangerie-demo")
    seen = {choose_composition("boulangerie", f"seed-{i}") for i in range(30)}
    assert seen == set(BAKERY_COMPOSITIONS)
    for niche in ("épicerie fine", "fleuriste", "fromagerie", "chocolatier"):
        assert choose_composition(niche, "x") is None
