"""Textes ancrés dans les avis (09/12/2026) : titre non générique, points forts vérifiés, aucun prénom, pas de
doublon entre démos. Aucun appel à Gemini."""

from __future__ import annotations

from core.copy_checks import (
    capitalized_names,
    headline_issues,
    identity_stems,
    similar,
    stems,
    text_issues,
    verified_highlights,
)
from tests.test_copywriter import PROFILE, FakeLlm, make_draft, make_raw
from agents.copywriter import generate_site_config

SALON_REVIEWS = [
    {"author": "Avis Google · avril 2026", "rating": 5,
     "text": "Un immense merci à Sylvie ! Son balayage est magnifique, je recommande vivement ce salon."},
    {"author": "Avis Google · mai 2026", "rating": 5,
     "text": "Balayage réussi et conseils au top, merci Sylvie pour votre patience avec ma fille."},
    {"author": "Avis Google · juin 2026", "rating": 4,
     "text": "Salon agréable, prix très attractifs et coupe homme rapide sans rendez-vous."},
]


def salon(**overrides: object) -> object:
    data: dict[str, object] = {
        "name": "Excellence Coiffure", "niche": "coiffeur", "city": "Villeneuve-d'Ascq",
        "address": "12 rue de la Paix, 59650 Villeneuve-d'Ascq", "categories": ["Salon de coiffure"],
        "reviews": SALON_REVIEWS, "services": [], "photos": [],
    }
    data.update(overrides)
    return make_raw(**data)


# --- briques ----------------------------------------------------------------------------------------------------------


def test_generic_headline_is_refused_and_grounded_one_accepted() -> None:
    raw = salon()
    identity = identity_stems(raw.name, raw.niche, raw.city, raw.categories)
    corpus = stems(r.text for r in raw.reviews)
    generic = headline_issues("Votre salon de coiffure à Villeneuve-d'Ascq", "Une équipe à l'écoute.",
                              identity=identity, corpus=corpus, highlights=[])
    assert [code for code, _ in generic] == ["generic_headline"]
    assert headline_issues("Des balayages lumineux à Villeneuve-d'Ascq", "Pour toute la famille.",
                           identity=identity, corpus=corpus, highlights=[]) == []
    # Un mot distinctif absent des données ne compte pas (rien d'inventé).
    assert headline_issues("Le spécialiste des extensions", "", identity=identity, corpus=corpus, highlights=[])


def test_highlights_need_exact_quote_and_two_reviews() -> None:
    reviews = {0: SALON_REVIEWS[0]["text"], 1: SALON_REVIEWS[1]["text"], 2: SALON_REVIEWS[2]["text"]}
    kept = verified_highlights(
        [("balayage est magnifique", [0, 1]),  # exact dans l'avis 0, « balayage » aussi dans l'avis 1
         ("balayage sublime", [0, 1]),  # pas mot pour mot
         ("prix très attractifs", [2]),  # un seul avis
         ("prix très attractifs", [2, 7])],  # avis inconnu
        reviews,
    )
    assert kept == ["balayage est magnifique"]


def test_highlight_must_show_in_headline_or_subheadline() -> None:
    raw = salon()
    identity = identity_stems(raw.name, raw.niche, raw.city, raw.categories)
    corpus = stems(r.text for r in raw.reviews)
    issues = headline_issues("Coupe homme rapide sans rendez-vous", "Prix attractifs.", identity=identity,
                             corpus=corpus, highlights=["balayage est magnifique"])
    assert [code for code, _ in issues] == ["missing_highlight"]


def test_first_names_from_reviews_are_detected_but_not_place_words() -> None:
    names = capitalized_names([r["text"] for r in SALON_REVIEWS], allowed={"villeneuve", "ascq"})
    assert "sylvie" in names
    assert "salon" not in names and "balayage" not in names  # début de phrase : pas un prénom
    assert not capitalized_names(["Très bien. Merci !"], set())
    composed = capitalized_names(["Merci à Jean-Pierre et d'Antoine, l’équipe de Marie-Laure."], set())
    assert {"jean", "pierre", "antoine", "marie", "laure"} <= composed
    # Mot en majuscule par emphase mais aussi écrit en minuscule ailleurs : pas un prénom.
    assert "accueil" not in capitalized_names(["Vraiment Super Accueil.", "un accueil parfait"], set())
    assert "croissants" not in capitalized_names(["J'adore Les Croissants", "les croissants sont bons"], set())


def test_generic_quality_words_do_not_make_a_headline_distinctive() -> None:
    raw = salon()
    identity = identity_stems(raw.name, raw.niche, raw.city, raw.categories)
    corpus = stems(["Des produits frais et savoureux, prix attractifs"])
    issues = headline_issues("Des produits frais et savoureux", "", identity=identity, corpus=corpus, highlights=[])
    assert [code for code, _ in issues] == ["generic_headline"]


def test_poor_data_does_not_require_grounded_headline() -> None:
    poor = salon(reviews=[], categories=[])
    issues = text_issues(headline="Coupes et couleurs à Villeneuve-d'Ascq", subheadline="", other_texts=[],
                         raw=poor, highlights=[], reviews={})
    assert issues == []  # aucun avis, ni description, ni prestation : pas d'exigence de mot ancré


def test_highlight_needs_same_distinctive_word_in_two_reviews() -> None:
    reviews = {0: "Très bon pain au levain.", 1: "Très bon accueil le matin."}
    assert verified_highlights([("Très bon pain", [0, 1])], reviews) == []  # « bon » ne suffit pas


def test_similar_headlines() -> None:
    assert similar("Votre salon de coiffure à Villeneuve-d'Ascq", "Votre salon de coiffure à Villeneuve-d’Ascq")
    assert not similar("Des balayages lumineux à Villeneuve-d'Ascq", "Votre salon de coiffure à Villeneuve-d'Ascq")


def test_text_issues_flags_first_name_and_duplicate() -> None:
    issues = text_issues(
        headline="Les balayages de Sylvie", subheadline="Une coiffeuse à l'écoute.", other_texts=[], raw=salon(),
        highlights=[], reviews={}, other_headlines=["Les balayages de Sylvie !"],
    )
    assert {code for code, _ in issues} >= {"first_name", "duplicate_headline"}
    assert any("sylvie" in message for code, message in issues if code == "first_name")  # message pour le LLM


# --- Copywriter : seconde tentative, puis « titre à revoir » ----------------------------------------------------------

GOOD = {"headline": "Des balayages lumineux à Villeneuve-d'Ascq", "subheadline": "Balayage, coupe et couleur.",
        "suggestedServices": [{"name": "Balayage", "description": "Des reflets naturels."},
                              {"name": "Coupe homme", "description": "Rapide, sans rendez-vous."}],
        "serviceDescriptions": [], "featuredReviewIds": [0]}
GENERIC = {**GOOD, "headline": "Votre salon de coiffure à Villeneuve-d'Ascq"}


async def test_generic_headline_is_retried_once_with_reasons() -> None:
    llm = FakeLlm(make_draft(**GENERIC), make_draft(**GOOD))
    gen = await generate_site_config(salon(), llm, PROFILE)
    assert gen.attempts == 2 and gen.text_warnings == ()
    assert gen.config.hero.headline == GOOD["headline"]
    assert "générique" in llm.calls[1]["prompt"]


async def test_still_generic_after_retry_is_kept_with_warning() -> None:
    gen = await generate_site_config(salon(), FakeLlm(make_draft(**GENERIC), make_draft(**GENERIC)), PROFILE)
    assert gen.config.hero.headline == GENERIC["headline"]
    assert gen.text_warnings == ("generic_headline",)  # des codes seulement : jamais d'extrait d'avis ni de prénom


async def test_duplicate_of_other_demo_is_retried() -> None:
    llm = FakeLlm(make_draft(**GOOD), make_draft(**{**GOOD, "headline": "Balayage et coupe homme sans rendez-vous"}))
    gen = await generate_site_config(salon(), llm, PROFILE, other_headlines=[GOOD["headline"]])
    assert gen.attempts == 2 and gen.config.hero.headline.startswith("Balayage et coupe")


async def test_first_name_in_service_description_is_refused() -> None:
    named = {**GOOD, "suggestedServices": [{"name": "Balayage", "description": "Par Sylvie, notre experte."}]}
    gen = await generate_site_config(salon(), FakeLlm(make_draft(**named), make_draft(**GOOD)), PROFILE)
    assert gen.attempts == 2 and all("Sylvie" not in (s.description or "") for s in gen.config.services_or_menu)
