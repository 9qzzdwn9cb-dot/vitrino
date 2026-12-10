"""FAQ construite par le CODE à partir de faits vérifiés (aucun LLM).

Chaque réponse recopie une donnée réelle du commerce (horaires, adresse, lien de réservation, téléphone, services
déclarés sur la fiche Google) ; une question sans fait pour y répondre n'est tout simplement pas posée. Aucune URL
dans le texte : le bouton du site porte déjà le lien de réservation.

Fonctions pures : ni réseau, ni base.
"""

from __future__ import annotations

from typing import Any, Final
from urllib.parse import urlsplit

from core.booking import booking_url
from core.layout import normalize
from schemas.raw_business import RawBusiness
from schemas.site_config import MAX_FAQ_ITEMS, FaqItem, SiteConfig

ANSWER_MAX: Final = 500
NO_HOURS_PLACEHOLDER: Final = "horaires : nous contacter"  # texte de secours du Copywriter : pas un fait

# Plateforme (nom affiché) d'après le domaine du lien de réservation.
_PLATFORMS: Final[tuple[tuple[str, str], ...]] = (
    ("planity.com", "Planity"), ("doctolib.fr", "Doctolib"), ("treatwell.fr", "Treatwell"),
    ("zenchef.com", "Zenchef"), ("thefork.fr", "TheFork"), ("thefork.com", "TheFork"),
    ("lafourchette.com", "TheFork"),
)


def format_phone(e164: str) -> str:
    """'+33612345678' -> '06 12 34 56 78' ; autre numéro : tel quel."""
    if e164.startswith("+33") and len(e164) == 12 and e164[3:].isdigit():
        national = "0" + e164[3:]
        return " ".join(national[i : i + 2] for i in range(0, 10, 2))
    return e164


def platform_name(url: str) -> str | None:
    host = (urlsplit(url).hostname or "").lower()
    for domain, name in _PLATFORMS:
        if host == domain or host.endswith("." + domain):
            return name
    return None


def _config_dict(config: SiteConfig | dict[str, Any]) -> dict[str, Any]:
    return config.model_dump(mode="json") if isinstance(config, SiteConfig) else config


def _fit(prefix: str, labels: list[str], suffix: str = ".") -> str | None:
    """``prefix`` + libellés séparés par « , » sans dépasser la taille d'une réponse (libellés en trop retirés)."""
    kept: list[str] = []
    for label in labels:
        if len(prefix) + len(", ".join([*kept, label])) + len(suffix) <= ANSWER_MAX:
            kept.append(label)
    return f"{prefix}{', '.join(kept)}{suffix}" if kept else None


# Libellés Google courants (anglais) -> français. Clé : texte normalisé (minuscules, sans accents).
_EN_TO_FR: Final[dict[str, str]] = {
    "credit cards": "Cartes de crédit", "debit cards": "Cartes de débit", "cash": "Espèces",
    "nfc mobile payments": "Paiements mobiles NFC", "mobile payments": "Paiements mobiles",
    "checks": "Chèques", "cheques": "Chèques", "meal vouchers": "Titres-restaurant",
    "restaurant vouchers": "Titres-restaurant",
    "wheelchair accessible entrance": "Entrée accessible en fauteuil roulant",
    "wheelchair accessible restroom": "Toilettes accessibles en fauteuil roulant",
    "wheelchair accessible parking lot": "Parking accessible en fauteuil roulant",
    "wheelchair accessible seating": "Places assises accessibles en fauteuil roulant",
    "free parking lot": "Parking gratuit", "paid parking lot": "Parking payant",
    "free street parking": "Stationnement gratuit dans la rue", "paid street parking": "Stationnement payant dans la rue",
    "on-site parking": "Parking sur place", "parking garage": "Parking couvert",
    "free parking garage": "Parking couvert gratuit", "paid parking garage": "Parking couvert payant",
}
_FR_KNOWN: Final[frozenset[str]] = frozenset(
    {normalize(v) for v in _EN_TO_FR.values()} | {"cheques", "titres restaurant", "titres-restaurant"}
)


def translate_label(label: str) -> str | None:
    """Libellé Google utilisable en français : traduit (table), français connu tel quel, sinon français probable
    (accents ou mots non listés avec caractères non ASCII) ; un libellé inconnu uniquement ASCII (anglais probable)
    est ignoré."""
    key = normalize(label).strip()
    if key in _EN_TO_FR:
        return _EN_TO_FR[key]
    if key in _FR_KNOWN or not label.isascii():
        return label
    return None


def _translated(labels: list[str]) -> list[str]:
    return list(dict.fromkeys(t for t in (translate_label(label) for label in labels) if t))


def _has_quote_signal(raw: RawBusiness) -> bool:
    """Le mot « devis » apparaît dans les données réelles du commerce (description, catégories, services, matériel)."""
    texts = [raw.description or "", *raw.categories]
    texts += [f"{s.name} {s.description or ''}" for s in raw.services]
    if raw.material is not None:
        texts += [f"{s.name} {s.description or ''}" for s in raw.material.services]
    return any("devis" in normalize(t) for t in texts)


def build_faq(raw: RawBusiness, config: SiteConfig | dict[str, Any]) -> list[FaqItem]:
    """Questions fréquentes déduites des seuls faits connus. Au plus ``MAX_FAQ_ITEMS`` ; liste vide si rien à dire."""
    cfg = _config_dict(config)
    practical = cfg.get("practicalInfo") or {}
    items: list[tuple[str, str]] = []

    hours = [h for h in practical.get("hours") or [] if isinstance(h, str) and h.strip()]
    if hours and hours[0].strip().casefold() != NO_HOURS_PLACEHOLDER:
        joined = " ; ".join(hours)
        if len(joined) <= ANSWER_MAX:
            items.append(("Quels sont vos horaires ?", joined))

    address = str(practical.get("address") or "").strip()
    if address:
        items.append(("Où vous trouver ?", f"Vous nous trouverez au {address}."))

    booking = booking_url(raw.external_booking_url) or booking_url(raw.material.booking_url if raw.material else None)
    platform = platform_name(booking) if booking else None
    if platform:
        answer = f"Vous pouvez réserver en ligne sur {platform}"
        answer += f", ou par téléphone au {format_phone(raw.phone)}." if raw.phone else "."
        items.append(("Comment réserver ?", answer))
    elif raw.phone:
        items.append(("Comment réserver ?", f"Appelez-nous au {format_phone(raw.phone)}."))

    services = cfg.get("servicesOrMenu") or []
    no_prices = not any(s.get("price") for s in services)
    if raw.phone and no_prices and _has_quote_signal(raw):
        items.append(("Faites-vous des devis ?",
                      f"Oui, sur demande : contactez-nous par téléphone au {format_phone(raw.phone)}."))

    amenities = raw.amenities
    if amenities is not None:
        for question, prefix, labels in (
            ("Quels moyens de paiement acceptez-vous ?", "Paiements acceptés : ", amenities.payments),
            ("Le lieu est-il accessible ?", "Accessibilité : ", amenities.accessibility),
            ("Peut-on se garer à proximité ?", "Stationnement : ", amenities.parking),
        ):
            answer = _fit(prefix, _translated(list(labels)))
            if answer:
                items.append((question, answer))

    return [FaqItem(question=q, answer=a) for q, a in items[:MAX_FAQ_ITEMS]]
