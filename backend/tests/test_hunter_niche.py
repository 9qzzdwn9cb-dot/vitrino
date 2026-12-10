"""Résolution du métier saisi vers les codes NAF (pluriel, accents, synonymes)."""

from __future__ import annotations

import pytest

from agents.hunter import NICHE_NAF, naf_codes_for, pick_company
from tests.test_hunter import company, etab, make_place


@pytest.mark.parametrize(
    ("niche", "key"),
    [
        ("coiffeur", "coiffeur"),
        ("coiffeurs", "coiffeur"),
        ("Coiffeurs", "coiffeur"),
        ("boulangeries", "boulangerie"),
        ("restaurants", "restaurant"),
        ("Pâtisseries", "patisserie"),
        ("Ostéopathes", "osteopathe"),
        ("coiffure", "coiffeur"),
        ("coiffures", "coiffeur"),
        ("salon de coiffure", "coiffeur"),
        ("salons de coiffure", "coiffeur"),
        ("coiffeuse", "coiffeur"),
        ("barber", "barbier"),
        ("barbers", "barbier"),
        ("barbershop", "barbier"),
        ("boulanger", "boulangerie"),
        ("boulangers", "boulangerie"),
        ("patissier", "patisserie"),
        ("boucher", "boucherie"),
        ("osteo", "osteopathe"),
        ("osteopathie", "osteopathe"),
    ],
)
def test_naf_codes_for_known_niches(niche: str, key: str) -> None:
    assert naf_codes_for(niche) == NICHE_NAF[key]


@pytest.mark.parametrize("niche", ["plombier", "", "s", "plombiers"])
def test_naf_codes_for_unknown_niche_is_none(niche: str) -> None:
    assert naf_codes_for(niche) is None


def test_address_fallback_works_with_plural_niche() -> None:
    place = make_place(title="Salon Marché Coiffure", categoryName="Coiffeur", categories=["Coiffeur"])
    gallery = [company("222222222", "SARL MARCHE", [etab("21 RUE DES LILAS 69009 LYON", naf="96.02A")])]
    match, how = pick_company(place, "coiffeurs", [], gallery)
    assert match is not None and match.siret_status == "VERIFIED" and how == "adresse + activité + nom"
    assert pick_company(place, "plombiers", [], gallery)[0] is None
