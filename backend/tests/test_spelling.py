"""Détection d'accents manquants : fautes courantes, préposition « à », ignorés, aucun faux positif."""

from __future__ import annotations

import pytest

from core.sms import to_gsm7
from core.spelling import MISSING_ACCENT_WORDS, missing_accents


def test_common_faults_in_order_and_deduplicated() -> None:
    text = "Un site est pret pour vous, a tester gratuitement. Il est tres pret."
    assert missing_accents(text) == ["pret → prêt", "a tester → à tester", "tres → très"]


@pytest.mark.parametrize("text,expected", [
    ("Votre site est cree et prepare", ["cree → créé"]),
    ("Voila le telephone", ["voila → voilà", "telephone → téléphone"]),
    ("A votre disposition, deja pret.", ["a votre → à votre", "deja → déjà", "pret → prêt"]),
    ("Bonjour. A votre service !", ["a votre → à votre"]),
    ("On vous attend, a bientot", ["a bientot → à bientôt"]),
    ("Un lien a decouvrir", ["a decouvrir → à découvrir"]),
    ("Disponible a partir de lundi", ["a partir → à partir"]),
    ("Votre salon a domicile", ["a domicile → à domicile"]),
    ("PRET A TESTER", ["pret → prêt", "a tester → à tester"]),
])
def test_case_and_punctuation(text: str, expected: list[str]) -> None:
    assert missing_accents(text) == expected


def test_a_as_verb_is_valid() -> None:
    for text in (
        "Il a créé un site pour vous.",
        "Notre équipe vous a préparé un site.",
        "Le fondateur, qui a conçu cette démo, vous écrit.",
        "Nous avons vu que votre salon a la meilleure note.",
        "Votre boutique a votre nom sur Google.",
        "On a testé la démo ; elle a plu.",
        "Ça a l'air simple.",
    ):
        assert missing_accents(text) == [], text


def test_a_preposition_after_pronoun_context_is_not_confused() -> None:
    assert missing_accents("Elle a partir de demain") == []  # sujet devant : verbe avoir, on ne tranche pas
    assert missing_accents("Un site a tester") == ["a tester → à tester"]


def test_ignored_words_from_business_and_city() -> None:
    text = "Bonjour Le Cafe de Paris, Telephone Service a Acces"
    assert missing_accents(text, ignore=("Telephone Service", "Acces")) == []
    assert missing_accents("Bonjour Bar Tres Bien", ignore=("Bar Très Bien",)) == []
    assert missing_accents("Bonjour Bar Tres Bien") == ["tres → très"]


def test_transliteration_is_flagged_after_to_gsm7() -> None:
    raw = "Bonjour, votre site est prêt."
    assert missing_accents(raw) == []  # le brut est correct
    assert missing_accents(to_gsm7(raw)) == ["pret → prêt"]


def test_no_false_positive_on_realistic_sms() -> None:
    sms = [
        "Bonjour Boulangerie Martin, vos clients vous notent très bien sur Google : nous avons préparé un site pour vous.",
        "Bonjour, un site vitrine a été créé pour votre salon. Il est visible au lien ci-dessous, essai gratuit une semaine.",
        "Bonjour Chez Léa ! On vous trouve sur Google, mais il manque un site simple avec la carte et les horaires.",
        "Bonjour, vos patients cherchent vos horaires depuis leur téléphone. Nous avons préparé une démo à tester.",
        "Bonjour Plomberie Durand, la plupart de vos clients comparent sur mobile avant d'appeler. Un site est disponible.",
        "Bonjour, votre site actuel s'affiche lentement sur mobile. Nous vous avons préparé une version rapide.",
        "Bonjour Salon Éclat, un site a été préparé pour vous : découvrez-le gratuitement pendant sept jours.",
        "Bonjour, on a pensé à vous. Le site a votre nom, vos photos et vos horaires, à essayer sans engagement.",
        "Bonjour Le Marche Vert, la boutique a sa place sur Google. Le site la présente en quelques secondes.",
        "Bonjour, ou que soient vos clients, ils peuvent vous joindre. La demo est ouverte a tout moment.",
    ]
    # La dernière phrase contient « a tout moment » en milieu de phrase après un nom : on tolère (pas de faux positif).
    for text in sms:
        assert missing_accents(to_gsm7(text)) == [], text


def test_word_list_is_closed_and_has_no_valid_french_words() -> None:
    ambiguous = {"a", "ou", "la", "cote", "marche", "prepare", "presente", "modifier", "elegant", "ca", "pres", "present"}
    assert ambiguous.isdisjoint(MISSING_ACCENT_WORDS)
    assert all(k == k.lower() and k.isascii() and k != v for k, v in MISSING_ACCENT_WORDS.items())
    assert 45 <= len(MISSING_ACCENT_WORDS) <= 80
