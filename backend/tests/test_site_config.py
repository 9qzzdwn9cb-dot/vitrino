"""Contrat site_config : ce que le site-template peut afficher sans risque."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from pydantic import ValidationError

from schemas.site_config import SiteConfig

VALID: dict[str, Any] = {
    "theme": {"primaryColor": "#1A2B3C", "secondaryColor": "#ffffff", "fontStyle": "modern"},
    "hero": {
        "headline": "Le meilleur pain de Lyon",
        "subheadline": "Artisan depuis 1987",
        "ctaText": "Appeler",
        "ctaLink": "tel:+33478000000",
        "heroImage": "https://img.example.com/a.jpg",
    },
    "socialProof": {"rating": 4.8, "reviewCount": 142, "featuredReviews": [{"author": "Marie", "text": "Top !"}]},
    "servicesOrMenu": [{"name": "Baguette", "price": "1,20 €", "description": "Tradition"}, {"name": "Gâteau"}],
    "practicalInfo": {
        "hours": ["Lun-Sam: 07h00 - 19h30"],
        "address": "1 rue X, 69001 Lyon",
        "googleMapsEmbedUrl": "https://www.google.com/maps/embed?pb=abc",
    },
    "legal": {
        "companyName": "Boulangerie Martin SARL",
        "siret": "90000001000018",
        "address": "1 rue X, 69001 Lyon",
        "contact": "+33478000000",
    },
}


def with_value(path: list[str], value: Any) -> dict[str, Any]:
    data = copy.deepcopy(VALID)
    node = data
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = value
    return data


def test_valid_config_round_trips_in_camel_case() -> None:
    config = SiteConfig.model_validate(VALID)
    assert config.model_dump(exclude_none=True) == {**VALID, "gallery": []}  # galerie vide par défaut
    assert SiteConfig.model_validate_json(config.model_dump_json()) == config


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (["socialProof", "rating"], "4.8"),  # strict : pas de coercition
        (["socialProof", "rating"], 5.5),
        (["theme", "primaryColor"], "red"),
        (["theme", "fontStyle"], "fancy"),
        (["hero", "ctaLink"], "javascript:alert(1)"),
        (["hero", "heroImage"], "http://x.com/a.jpg"),
        (["practicalInfo", "googleMapsEmbedUrl"], "https://evil.com/maps"),
        (["legal", "siret"], "90000001000019"),  # clé de Luhn fausse
        (["legal", "contact"], "04 78 00 00 00"),  # format international exigé
        (["legal", "contact"], "pas-un-email"),
        (["hero", "headline"], "x" * 91),
        (["hero", "bonus"], "x"),  # champ inconnu
        (["servicesOrMenu"], []),
    ],
)
def test_invalid_values_are_rejected(path: list[str], value: Any) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(with_value(path, value))


@pytest.mark.parametrize("contact", ["+33478000000", "contact@boulangerie.fr"])
def test_contact_accepts_phone_or_email(contact: str) -> None:
    assert SiteConfig.model_validate(with_value(["legal", "contact"], contact)).legal.contact == contact
