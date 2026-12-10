"""Agent Hunter : trouve des commerces locaux sans site (ou au site médiocre).

Pipeline pour une recherche « <métier> à <ville> » :
  1. Google Maps (Apify) : fiche, horaires, photos, avis (sans données personnelles).
  2. Filtres : fermé, hors France, sans téléphone, déjà en base.
  3. PageSpeed mobile : on garde les commerces sans site ou au score < seuil.
  4. SIRET (Recherche d'Entreprises) : rapprochement STRICT par adresse
     d'établissement (ou GPS) ; dans le doute, le commerce est écarté.
     Les entreprises opposées à la prospection commerciale sont exclues.
  5. Enregistrement en statut SCRAPED avec raw_data (RawBusiness) + rapport dans agent_tasks.

Usage : ``python -m agents.hunter boulangerie Lyon --max 10 [--generate]`` (depuis backend/).
"""

from __future__ import annotations

import argparse
import asyncio
import html
import logging
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from supabase import AsyncClient

from core.agents import get_agent_profile
from core.booking import BOOKING_DOMAINS, booking_url
from core.config import get_settings
from core.database import (
    MIGRATION_011_HINT,
    MIGRATION_034_HINT,
    fetch_all,
    get_supabase,
    is_missing_column_error,
)
from core.costs import EST_COST_PER_PLACE
from core.dnc import load_do_not_contact, record_opt_out
from core.phone import is_mobile, normalize_phone
from integrations import pagespeed, recherche_entreprises
from integrations.apify_maps import (
    MapsPlace,
    MapsReview,
    extract_amenities,
    fetch_place_photos,
    place_photos,
    search_places,
)
from schemas.raw_business import RawBusiness

logger = logging.getLogger("vitro.hunter")

GPS_MATCH_METERS = 30.0
MAX_REVIEWS_KEPT = 30  # matière des textes (points forts répétés dans les avis)
MAX_PHOTOS_KEPT = 12  # propriétaire d'abord ; la sélection limite ensuite les photos de clients

# Score de vendabilité (0-100) : le Copywriter automatique ne se lance qu'à partir de SELLABILITY_THRESHOLD.
SELLABILITY_THRESHOLD = 70
SLOW_SITE_MAX = 35  # PageSpeed mobile < 35 = « lent » (indépendant du filtre pagespeed_max_score)
SCORE_SLOW_OR_NO_SITE = 30  # pas de site, ou PageSpeed mobile sous le seuil
SCORE_MOBILE_PHONE = 25
SCORE_REVIEWS = 15  # plus de MIN_REVIEWS avis
SCORE_RATING = 10  # note >= MIN_RATING
SCORE_PHOTOS = 20  # au moins MIN_PHOTOS photos sur la fiche
MIN_REVIEWS = 20  # strictement supérieur
MIN_RATING = 4.2
MIN_PHOTOS = 3

SiretStatus = Literal["VERIFIED", "TO_VERIFY"]
MatchKind = Literal["STREET", "GPS"]

# Codes NAF par métier (recherche de secours par adresse uniquement).
NICHE_NAF: dict[str, set[str]] = {
    "boulangerie": {"10.71A", "10.71B", "10.71C", "10.71D", "47.24Z"},
    "patisserie": {"10.71A", "10.71B", "10.71C", "10.71D", "47.24Z"},
    "coiffeur": {"96.02A"},
    "barbier": {"96.02A"},
    "restaurant": {"56.10A", "56.10B", "56.10C", "56.30Z"},
    "boucherie": {"47.22Z", "10.13B"},
    "fleuriste": {"47.76Z"},
    "osteopathe": {"86.90E", "86.90F"},
}

# Synonymes de métier (clé normalisée : slug sans tirets) vers une clé de NICHE_NAF.
NICHE_ALIASES: dict[str, str] = {
    "coiffure": "coiffeur",
    "coiffeuse": "coiffeur",
    "salondecoiffure": "coiffeur",
    "salonsdecoiffure": "coiffeur",
    "barber": "barbier",
    "barbershop": "barbier",
    "boulanger": "boulangerie",
    "patissier": "patisserie",
    "boucher": "boucherie",
    "osteo": "osteopathe",
    "osteopathie": "osteopathe",
}


def naf_codes_for(niche: str) -> set[str] | None:
    """Codes NAF du métier saisi (pluriel, accents, synonymes tolérés), ou None si inconnu."""
    key = slugify(niche).replace("-", "")
    candidates = [key]
    if key.endswith(("s", "x")):
        candidates.append(key[:-1])
    for candidate in candidates:
        resolved = candidate if candidate in NICHE_NAF else NICHE_ALIASES.get(candidate)
        if resolved in NICHE_NAF:
            return NICHE_NAF[resolved]
    return None


# « Site » qui n'en est pas un : le commerce n'a pas de vrai site web.
NOT_A_WEBSITE = (
    "facebook.com", "instagram.com", "linktr.ee", "pagesjaunes.fr", "tripadvisor.", "ubereats.com",
    "deliveroo.", "just-eat.", "google.com", "business.site", "wa.me", *BOOKING_DOMAINS,
)

_DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]
_DAY_ABBR = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"]
_MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre",
           "novembre", "décembre"]


# -----------------------------------------------------------------------------
# Normalisation des données Google
# -----------------------------------------------------------------------------


def strip_accents(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def slugify(text: str, max_length: int = 50) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", strip_accents(text).lower()).strip("-")
    return slug[:max_length].rstrip("-") or "commerce"


_SMALL_WORDS = {"de", "du", "des", "la", "le", "les", "et", "à", "au", "aux", "en", "sur", "chez"}


def display_name(title: str) -> str:
    """'boulangerie henri gay' / 'BOULANGERIE HENRI GAY' -> 'Boulangerie Henri Gay'. Casse mixte inchangée."""
    title = re.sub(r"\s+", " ", title).strip()
    if not (title.islower() or title.isupper()):
        return title
    words = title.lower().split(" ")
    return " ".join(
        w if i > 0 and w in _SMALL_WORDS else re.sub(r"(^|[-'’])(\w)", lambda m: m[1] + m[2].upper(), w)
        for i, w in enumerate(words)
    )


def has_real_website(url: str | None) -> bool:
    if not url:
        return False
    if ":" in url.split("/", 1)[0] and not url.lower().startswith(("http://", "https://")):
        return False  # javascript:, mailto:, data: … ne sont pas des sites web
    host = (urlsplit(url if "://" in url else f"https://{url}").hostname or "").lower()
    return bool(host) and not any(marker in host for marker in NOT_A_WEBSITE)


def format_opening_hours(entries: list[Any]) -> list[str]:
    """[{day: 'lundi', hours: '07:00 to 19:00'}…] -> ['Lun–Ven : 07h00 – 19h00', 'Dim : fermé']."""
    by_day: dict[int, str] = {}
    for entry in entries:
        day = strip_accents(str(entry.day if hasattr(entry, "day") else entry["day"])).lower().strip()
        hours = str(entry.hours if hasattr(entry, "hours") else entry["hours"]).strip()
        if day in _DAYS:
            hours = re.sub(r"(\d{1,2}):(\d{2})", lambda m: f"{int(m[1]):02d}h{m[2]}", hours)
            hours = hours.replace(" to ", " – ")
            by_day[_DAYS.index(day)] = "fermé" if hours.lower() in ("fermé", "ferme", "closed") else hours

    lines: list[str] = []
    day = 0
    while day < 7:
        if day not in by_day:
            day += 1
            continue
        end = day
        while end + 1 < 7 and by_day.get(end + 1) == by_day[day]:
            end += 1
        label = _DAY_ABBR[day] if end == day else f"{_DAY_ABBR[day]}–{_DAY_ABBR[end]}"
        lines.append(f"{label} : {by_day[day]}"[:60])
        day = end + 1
    return lines


def clean_review_text(text: str) -> str:
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.IGNORECASE)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return re.sub(r"\s+", " ", text).strip()


def review_label(published_at: datetime | None) -> str:
    """Auteur affiché : aucune donnée personnelle n'est collectée (RGPD)."""
    if published_at is None:
        return "Avis Google"
    return f"Avis Google · {_MONTHS[published_at.month - 1]} {published_at.year}"


def to_raw_reviews(reviews: list[MapsReview]) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for review in reviews:
        if not review.text or (review.original_language not in (None, "fr")):
            continue
        text = clean_review_text(review.text)
        if not text:
            continue
        stars = review.stars if review.stars and 1 <= review.stars <= 5 else None
        kept.append({"author": review_label(review.published_at), "text": text, "rating": stars})
    return kept[:MAX_REVIEWS_KEPT]


def clean_address(address: str) -> str:
    return re.sub(r",\s*France$", "", address.strip())


def sellability_score(place: MapsPlace, has_slow_or_no_site: bool) -> int:
    """Score de vendabilité 0-100, déterministe (jamais décidé par un LLM). Les photos comptées sont celles de
    la fiche Google (``images_count``), pas celles récupérées."""
    score = 0
    if has_slow_or_no_site:
        score += SCORE_SLOW_OR_NO_SITE
    if is_mobile(normalize_phone(place.phone)):
        score += SCORE_MOBILE_PHONE
    if place.reviews_count > MIN_REVIEWS:
        score += SCORE_REVIEWS
    if place.rating is not None and place.rating >= MIN_RATING:
        score += SCORE_RATING
    if place.images_count >= MIN_PHOTOS:
        score += SCORE_PHOTOS
    return score


# -----------------------------------------------------------------------------
# Rapprochement SIRET (strict)
# -----------------------------------------------------------------------------

_STREET_TYPES = {
    "AV": "AVENUE", "AVE": "AVENUE", "BD": "BOULEVARD", "BLD": "BOULEVARD", "BOUL": "BOULEVARD",
    "PL": "PLACE", "CHE": "CHEMIN", "CHEM": "CHEMIN", "RTE": "ROUTE", "IMP": "IMPASSE", "ALL": "ALLEE",
    "QU": "QUAI", "FG": "FAUBOURG", "FBG": "FAUBOURG", "CRS": "COURS", "SQ": "SQUARE", "PROM": "PROMENADE",
    "ST": "SAINT", "STE": "SAINTE", "PR": "PROFESSEUR", "DR": "DOCTEUR", "GAL": "GENERAL", "MAL": "MARECHAL",
}
_STOP = {"DE", "DU", "DES", "LA", "LE", "LES", "L", "D", "ET"}


@dataclass(frozen=True)
class AddressKey:
    numbers: frozenset[int]
    street: str
    postal_code: str | None


def address_key(address: str) -> AddressKey:
    """'61-65 61 RUE BELLEVUE 69009 LYON' -> ({61, 65}, 'RUE BELLEVUE', '69009')."""
    text = re.sub(r"[^A-Z0-9 -]", " ", strip_accents(address).upper().replace("’", " ").replace("'", " "))
    postal = re.search(r"\b(\d{5})\b", text)
    before = text[: postal.start()] if postal else text
    tokens = before.replace(",", " ").split()

    numbers: set[int] = set()
    i = 0
    while i < len(tokens) and re.fullmatch(r"\d+[A-Z]?(-\d+[A-Z]?)?|BIS|TER|QUATER", tokens[i]):
        numbers.update(int(n) for n in re.findall(r"\d+", tokens[i]))
        i += 1
    words = [_STREET_TYPES.get(t, t) for t in tokens[i:] if t not in _STOP and not t.isdigit()]
    return AddressKey(frozenset(numbers), " ".join(words), postal[1] if postal else None)


def addresses_match(a: str, b: str) -> bool:
    ka, kb = address_key(a), address_key(b)
    return (
        bool(ka.street)
        and ka.street == kb.street
        and bool(ka.numbers & kb.numbers)
        and (ka.postal_code is None or kb.postal_code is None or ka.postal_code == kb.postal_code)
    )


def distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    rlat1, rlat2 = math.radians(lat1), math.radians(lat2)
    dlat, dlng = rlat2 - rlat1, math.radians(lng2 - lng1)
    h = math.sin(dlat / 2) ** 2 + math.cos(rlat1) * math.cos(rlat2) * math.sin(dlng / 2) ** 2
    return 6_371_000 * 2 * math.asin(math.sqrt(h))


def establishment_matches(place: MapsPlace, etab: dict[str, Any]) -> MatchKind | None:
    """Même établissement physique : actif, même code postal, et rue concordante (``STREET``) ou à moins de
    30 m (``GPS``, sans rue concordante : le SIRET reste « à vérifier »). ``None`` si rien ne concorde."""
    if etab.get("etat_administratif") != "A" or etab.get("code_postal") != place.postal_code:
        return None
    if place.street and etab.get("adresse") and addresses_match(f"{place.street} {place.postal_code}", etab["adresse"]):
        return "STREET"
    try:
        lat, lng = float(etab["latitude"]), float(etab["longitude"])
    except (KeyError, TypeError, ValueError):
        return None
    if place.lat is not None and place.lng is not None and distance_m(place.lat, place.lng, lat, lng) <= GPS_MATCH_METERS:
        return "GPS"
    return None


_GENERIC_NAME_WORDS = {"BOULANGERIE", "PATISSERIE", "PATISSIER", "SARL", "SAS", "SASU", "EURL", "SNC", "SALON",
                       "COIFFURE", "COIFFEUR", "RESTAURANT", "CAFE", "MAISON", "CHEZ", "BOUCHERIE", "LYON", "PARIS"}


def _name_tokens(text: str) -> set[str]:
    words = re.findall(r"[A-Z0-9]{3,}", strip_accents(text).upper())
    return {w for w in words if w not in _GENERIC_NAME_WORDS}


def _company_name_tokens(company: dict[str, Any], etab: dict[str, Any]) -> set[str]:
    parts = [company.get("nom_complet") or "", etab.get("nom_commercial") or "", *(etab.get("liste_enseignes") or [])]
    parts += [str(d.get("nom") or "") for d in company.get("dirigeants") or []]
    return set().union(*(_name_tokens(p) for p in parts))


@dataclass(frozen=True)
class CompanyMatch:
    company: dict[str, Any]
    establishment: dict[str, Any]
    kind: Literal["STREET", "GPS", "ACTIVITY"] = "STREET"  # ACTIVITY : repli par adresse (NAF + nom)

    @property
    def siret_status(self) -> SiretStatus:
        """GPS seul (sans rue concordante) = « à vérifier » ; code postal + rue, ou NAF + nom = vérifié."""
        return "TO_VERIFY" if self.kind == "GPS" else "VERIFIED"


def _matching_candidates(place: MapsPlace, results: list[dict[str, Any]]) -> list[CompanyMatch]:
    candidates: dict[str, CompanyMatch] = {}
    for company in results:
        best: CompanyMatch | None = None
        for etab in company.get("matching_etablissements") or []:
            kind = establishment_matches(place, etab)
            if kind == "STREET":
                best = CompanyMatch(company, etab, kind)
                break
            if kind == "GPS" and best is None:
                best = CompanyMatch(company, etab, kind)
        if best is not None:
            candidates.setdefault(company["siren"], best)
    return list(candidates.values())


def pick_company(
    place: MapsPlace, niche: str, by_name: list[dict[str, Any]], by_address: list[dict[str, Any]]
) -> tuple[CompanyMatch | None, str]:
    """Choisit l'entreprise du commerce, ou None avec la raison du refus."""
    candidates = _matching_candidates(place, by_name)
    if len(candidates) == 1:
        if candidates[0].kind == "GPS":
            return candidates[0], "nom + GPS seul (SIRET à vérifier)"
        return candidates[0], "nom + adresse"
    if len(candidates) > 1:
        return None, f"SIRET ambigu ({len(candidates)} entreprises à cette adresse)"

    naf = naf_codes_for(niche)
    if not naf:
        return None, "SIRET introuvable (métier sans code NAF connu pour la recherche par adresse)"
    title_tokens = _name_tokens(place.title)
    fallback = [
        m
        for m in _matching_candidates(place, by_address)
        if (m.establishment.get("activite_principale") or m.company.get("activite_principale")) in naf
        and title_tokens & _company_name_tokens(m.company, m.establishment)
    ]
    if len(fallback) == 1:  # code postal + activité NAF + nom : vérifié, même sans rue identique
        return CompanyMatch(fallback[0].company, fallback[0].establishment, "ACTIVITY"), "adresse + activité + nom"
    return None, "SIRET introuvable avec certitude" if not fallback else "SIRET ambigu"


def _title(text: str) -> str:
    return " ".join(w.capitalize() for w in text.split())


def director_name(company: dict[str, Any]) -> str | None:
    for person in company.get("dirigeants") or []:
        if person.get("type_dirigeant") == "personne physique" and person.get("nom"):
            first = str(person.get("prenoms") or "").split()[:1]
            last = re.sub(r"\s*\(.*?\)", "", str(person["nom"])).strip()
            return _title(" ".join([*first, last]))[:120] or None
        if person.get("type_dirigeant") == "personne morale" and person.get("denomination"):
            return str(person["denomination"])[:120]
    return None


def company_legal(match: CompanyMatch) -> dict[str, Any]:
    company = match.company
    name = company.get("nom_raison_sociale") or re.sub(r"\s*\(.*?\)", "", company.get("nom_complet") or "")
    return {
        "company_name": name.strip()[:160],
        "siret": match.establishment["siret"],
        "head_office_address": (company.get("siege") or {}).get("adresse") or match.establishment["adresse"],
        "director": director_name(company),
    }


# -----------------------------------------------------------------------------
# Construction du RawBusiness
# -----------------------------------------------------------------------------


def build_raw_business(place: MapsPlace, niche: str, legal: dict[str, Any]) -> RawBusiness:
    photos = place_photos(place)[:MAX_PHOTOS_KEPT]
    return RawBusiness.model_validate(
        {
            "name": display_name(place.title)[:160],
            "niche": niche,
            "city": place.city or "",
            "postal_code": place.postal_code,
            "address": clean_address(place.address or ""),
            "google_place_id": place.place_id,
            "phone": normalize_phone(place.phone),
            "website": place.website if place.website and place.website.startswith("https://") else None,
            # Le lien « reserver » de Google (reserveTableUrl) n'est pas un partenaire : seul le site compte.
            "external_booking_url": booking_url(place.website),
            "description": place.description,
            "categories": place.categories[:10],
            "opening_hours": format_opening_hours(place.opening_hours)[:14],
            "rating": place.rating,
            "review_count": place.reviews_count,
            "reviews": to_raw_reviews(place.reviews),
            "photos": [url for url, _ in photos],
            "owner_photos": [url for url, by_owner in photos if by_owner],
            "services": [],
            "amenities": extract_amenities(place.additional_info),
            "legal": legal,
        }
    )


# -----------------------------------------------------------------------------
# Orchestration
# -----------------------------------------------------------------------------


class HunterError(RuntimeError):
    """Échec de la mission (ex. migration 011 non appliquée)."""


@dataclass
class HuntReport:
    query: str
    found: int = 0
    apify_cost_usd: float = 0.0
    generation_cost_usd: float = 0.0
    saved: list[str] = field(default_factory=list)
    generated: list[str] = field(default_factory=list)
    skipped: list[dict[str, str]] = field(default_factory=list)
    scores: dict[str, int] = field(default_factory=dict)  # slug -> score de vendabilité enregistré
    siret_to_verify: list[str] = field(default_factory=list)  # slugs dont le SIRET reste « à vérifier »
    not_generated: list[dict[str, Any]] = field(default_factory=list)  # {slug, score, reason}

    def skip(self, place: MapsPlace, reason: str) -> None:
        self.skipped.append({"name": place.title, "reason": reason})

    def as_payload(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "found": self.found,
            "saved": self.saved,
            "generated": self.generated,
            "scores": self.scores,
            "siret_to_verify": self.siret_to_verify,
            "not_generated": self.not_generated,
            "skipped": self.skipped,
            "usage": {
                "apify_cost_usd": round(self.apify_cost_usd, 4),
                "generation_cost_usd": round(self.generation_cost_usd, 4),
            },
        }


# Sous-domaines techniques de la marque : une démo ne doit jamais en porter le nom
# (ex. `qg.<domaine>` est le QG, routé par le tunnel avant le site-template).
RESERVED_SLUGS: frozenset[str] = frozenset(
    {"qg", "www", "www2", "mail", "api", "origine", "cname", "admin", "app", "status", "staging", "preview", "demo"}
)


def unique_slug(base_name: str, city: str, taken: set[str]) -> str:
    taken = taken | RESERVED_SLUGS
    for candidate in (slugify(base_name), slugify(f"{base_name} {city}")):
        if candidate not in taken:
            return candidate
    n = 2
    while f"{slugify(f'{base_name} {city}', 46)}-{n}" in taken:
        n += 1
    return f"{slugify(f'{base_name} {city}', 46)}-{n}"


async def _find_company(place: MapsPlace, niche: str, http: httpx.AsyncClient) -> tuple[CompanyMatch | None, str]:
    """Entreprise du commerce (nom puis, en secours, adresse) : (rapprochement | None, raison). Laisse passer
    ``EntreprisesApiError`` : l'appelant décide (le Hunter écarte, l'ajout manuel garde la fiche « à vérifier »)."""
    by_name = await recherche_entreprises.search(http, place.title, place.postal_code or "")
    match, how = pick_company(place, niche, by_name, [])
    niche_has_naf = naf_codes_for(niche) is not None
    if match is None and "introuvable" in how and place.street and niche_has_naf:
        by_address = await recherche_entreprises.search(http, place.street, place.postal_code or "")
        match, how = pick_company(place, niche, by_name, by_address)
    return match, how


def registry_refusal(company: dict[str, Any]) -> str | None:
    """Raison pour laquelle le registre interdit la prospection de cette entreprise, sinon None."""
    if company.get("opposition_diffusion_commerciale"):
        return "opposition à la prospection commerciale (registre)"
    if company.get("statut_diffusion") != "O":
        return "données légales non diffusibles"
    return None


async def _qualify(
    place: MapsPlace,
    niche: str,
    http: httpx.AsyncClient,
    pagespeed_key: str | None,
    max_score: int,
) -> tuple[RawBusiness, int | None, str | None, SiretStatus] | str:
    """Renvoie (raw, audit_score, ancien_site, statut du SIRET) si le commerce est une cible, sinon la raison du refus."""
    audit_score: int | None = None
    old_site: str | None = None
    if has_real_website(place.website):
        if not pagespeed_key:
            return "a un site (pas de clé PageSpeed pour l'auditer)"
        try:
            audit_score = await pagespeed.mobile_score(http, place.website or "", pagespeed_key)
        except pagespeed.PageSpeedError as exc:
            return f"audit impossible : {exc}"
        if audit_score >= max_score:
            return f"site correct (mobile {audit_score}/100)"
        old_site = place.website

    try:
        match, how = await _find_company(place, niche, http)
    except recherche_entreprises.EntreprisesApiError as exc:
        return str(exc)
    if match is None:
        return how
    if (refusal := registry_refusal(match.company)) is not None:
        return refusal

    try:
        raw = build_raw_business(place, niche, company_legal(match))
    except ValueError as exc:  # ValidationError hérite de ValueError
        return f"données incomplètes : {str(exc).splitlines()[0]}"
    logger.info("%s -> SIRET %s (%s)", place.title, raw.legal.siret, how)
    return raw, audit_score, old_site, match.siret_status


def basic_refusal(place: MapsPlace, phone: str | None) -> str | None:
    """Filtres communs au Hunter et à l'ajout manuel : fermé, hors France, sans téléphone."""
    if place.permanently_closed or place.temporarily_closed:
        return "fermé"
    if place.country_code not in (None, "FR") or not place.postal_code:
        return "hors France ou sans code postal"
    if phone is None:
        return "pas de téléphone (contact obligatoire)"
    return None


def business_row(raw: RawBusiness, niche: str, slug: str, audit_score: int | None, old_site: str | None, score: int,
                 siret_status: SiretStatus) -> dict[str, Any]:
    """Ligne ``businesses`` d'un commerce trouvé (statut SCRAPED), identique pour le Hunter et l'ajout manuel."""
    return {
        "slug": slug,
        "name": raw.name,
        "niche": niche,
        "phone": raw.phone,
        "address": raw.address,
        "siret": raw.legal.siret,
        "old_website_url": old_site,
        "audit_score": audit_score,
        "status": "SCRAPED",
        "raw_data": raw.model_dump(mode="json"),
        "sellability_score": score,
        "siret_status": siret_status,
    }


async def insert_business(db: AsyncClient, row: dict[str, Any], *, hint: str = MIGRATION_011_HINT) -> str | None:
    """Insère la ligne ; colonne absente (migration pas appliquée) = ``HunterError`` claire. Renvoie l'id si la base le rend."""
    try:
        data = (await db.table("businesses").insert(row).execute()).data
    except Exception as exc:
        if is_missing_column_error(exc):
            raise HunterError(hint) from exc
        raise
    return str(data[0]["id"]) if isinstance(data, list) and data and "id" in data[0] else None


async def load_existing(db: AsyncClient) -> list[dict[str, Any]]:
    """Commerces déjà en base (slug, téléphone, fiche Google). Lit AVANT Apify : détecte la migration 011 manquante."""
    try:
        return await fetch_all(db.table("businesses").select(
            "id, slug, phone, place_id:raw_data->>google_place_id, sellability_score, siret_status"), "id")
    except Exception as exc:
        if is_missing_column_error(exc):
            raise HunterError(MIGRATION_011_HINT) from exc
        raise


async def run_hunter(
    niche: str,
    city: str,
    max_places: int,
    *,
    generate: bool = False,
    db: AsyncClient | None = None,
) -> HuntReport:
    settings = get_settings()
    if settings.apify_api_token is None:
        raise RuntimeError("VITRO_APIFY_API_TOKEN manquant dans .env")
    db = db or await get_supabase()
    await get_agent_profile(db, "HUNTER")  # lève si l'agent est désactivé

    report = HuntReport(query=f"{niche} à {city}")
    # Tous motifs (STOP ou déjà contacté) : ne jamais re-scraper. Lecture AVANT Apify ; une erreur fait échouer la mission.
    opted_out = await load_do_not_contact(db)
    # Lecture AVANT Apify (payant) : détecte aussi une migration 011 non appliquée avant toute dépense.
    existing = await load_existing(db)
    result = await search_places(
        token=settings.apify_api_token.get_secret_value(),
        actor_id=settings.apify_gmaps_actor_id,
        query=niche,
        location=f"{city}, France",
        max_places=max_places,
        # Plafond Apify : le réglage, relevé au besoin à l'estimation déjà réservée sur le budget du jour (30 avis et
        # 12 photos par lieu : 0,50 $ ne couvrent plus que ~19 lieux).
        max_charge_usd=max(settings.hunter_max_charge_usd, max_places * EST_COST_PER_PLACE),
    )
    report.found, report.apify_cost_usd = len(result.places), result.cost_usd

    taken_slugs = {row["slug"] for row in existing}
    known_phones = {row["phone"] for row in existing if row["phone"]}
    known_places = {row["place_id"] for row in existing if row["place_id"]}

    # Empreintes de la liste d'opposition pour tous les lieux (une RPC par lot), avant les comparaisons synchrones.
    await opted_out.prepare(db, phones=[normalize_phone(p.phone) for p in result.places],
                            place_ids=[p.place_id for p in result.places])
    candidates: list[MapsPlace] = []
    for place in result.places:
        phone = normalize_phone(place.phone)
        if (refusal := basic_refusal(place, phone)) is not None:
            report.skip(place, refusal)
        elif opted_out.blocks(phone=phone, place_id=place.place_id):
            report.skip(place, "liste d'opposition (STOP ou déjà contacté)")
        elif place.place_id in known_places or phone in known_phones:
            report.skip(place, "déjà en base")
        else:
            known_phones.add(phone)
            known_places.add(place.place_id)
            candidates.append(place)

    pagespeed_key = settings.pagespeed_api_key.get_secret_value() if settings.pagespeed_api_key else None
    async with httpx.AsyncClient(headers={"User-Agent": f"{settings.brand_token}-Hunter/0.1"}) as http:
        outcomes = await asyncio.gather(
            *(_qualify(p, niche, http, pagespeed_key, settings.pagespeed_max_score) for p in candidates)
        )

    for place, outcome in zip(candidates, outcomes, strict=True):
        if isinstance(outcome, str):
            report.skip(place, outcome)
            continue
        raw, audit_score, old_site, siret_status = outcome
        if await opted_out.check(db, siret=raw.legal.siret, phone=raw.phone, place_id=raw.google_place_id):
            report.skip(place, "liste d'opposition (STOP ou déjà contacté)")
            continue
        slug = unique_slug(raw.name, raw.city, taken_slugs)
        taken_slugs.add(slug)
        slow_or_no_site = old_site is None or (audit_score is not None and audit_score < SLOW_SITE_MAX)
        score = sellability_score(place, slow_or_no_site)
        row = business_row(raw, niche, slug, audit_score, old_site, score, siret_status)
        await insert_business(db, row)
        report.saved.append(slug)
        report.scores[slug] = score
        if siret_status == "TO_VERIFY":
            report.siret_to_verify.append(slug)
            logger.warning("%s : SIRET à vérifier (rapprochement GPS seul)", slug)

    await db.table("agent_tasks").insert(
        {"agent_name": "HUNTER", "action_type": "HUNT", "status": "EXECUTED", "payload": report.as_payload()}
    ).execute()

    if generate and report.saved:
        from agents.copywriter import (  # import local : évite un cycle
            CopywriterError,
            run_copywriter,
        )

        for slug in report.saved:
            score = report.scores[slug]
            if score < SELLABILITY_THRESHOLD:
                report.not_generated.append(
                    {"slug": slug, "score": score, "reason": f"score {score}/100 < {SELLABILITY_THRESHOLD}"})
                continue
            try:
                generation = await run_copywriter(slug, db=db)
                report.generated.append(slug)
                report.generation_cost_usd += generation.usage.cost_usd
            except CopywriterError as exc:
                logger.warning("Copywriter %s : %s", slug, exc)
                if exc.usage is not None:  # coût déjà dépensé avant l'échec
                    report.generation_cost_usd += exc.usage.cost_usd
    return report


# -----------------------------------------------------------------------------
# Ajout d'un commerce choisi par le fondateur (même traitement qu'un lieu trouvé par le Hunter)
# -----------------------------------------------------------------------------

ManualSource = Literal["MANUAL", "INBOUND"]
PLACE_ID_PATTERN = r"^ChIJ[A-Za-z0-9_-]{10,}$"  # identifiant de fiche Google (ex. ChIJN1t_tDeuEmsRUsoyG83frY4)
MAX_PLACE_CANDIDATES = 5

# Codes de refus (journalisés dans agent_tasks) et texte lisible renvoyé au QG.
REFUSALS: dict[str, str] = {
    "NOT_FOUND": "fiche Google introuvable",
    "CONTACT_NOT_FOUND": "message de contact introuvable",
    "CLOSED": "fermé",
    "OUT_OF_FRANCE": "hors France ou sans code postal",
    "NO_PHONE": "pas de téléphone (contact obligatoire)",
    "ALREADY_KNOWN": "déjà en base",
    "DNC": "liste d'opposition (STOP ou déjà contacté)",
    "REGISTRY": "opposition à la prospection commerciale ou données non diffusibles (registre)",
    "REGISTRY_UNAVAILABLE": "registre des entreprises indisponible : réessayez dans quelques minutes",
    "INCOMPLETE": "données de la fiche incomplètes (adresse manquante ?)",
}
_BASIC_REFUSAL_CODES = {
    "fermé": "CLOSED",
    "hors France ou sans code postal": "OUT_OF_FRANCE",
    "pas de téléphone (contact obligatoire)": "NO_PHONE",
}


class ManualAddSetupError(HunterError, LookupError):
    """Migration non appliquée : réglage à faire par le fondateur, pas une panne de l'agent (coupe-circuit épargné)."""


@dataclass
class AddBusinessReport:
    place_id: str
    source: ManualSource
    slug: str | None = None
    business_id: str | None = None
    refusal_code: str | None = None
    existing_slug: str | None = None
    apify_cost_usd: float = 0.0
    sellability_score: int | None = None
    audit_score: int | None = None
    siret_status: SiretStatus | None = None
    has_old_site: bool = False
    opposition_list: bool = False  # INBOUND seulement : la fiche est créée, la prospection reste bloquée
    registry_blocked: bool = False  # idem, pour le registre (opposition / non diffusible)
    reviews: int = 0
    photos: int = 0

    @property
    def created(self) -> bool:
        return self.slug is not None

    def refuse(self, code: str, existing_slug: str | None = None) -> AddBusinessReport:
        self.refusal_code, self.existing_slug = code, existing_slug
        return self

    def as_payload(self) -> dict[str, Any]:
        """Résultat du job lu par le QG : ``slug`` si créé, sinon ``reason`` lisible (+ ``existing_slug`` si doublon)."""
        payload: dict[str, Any] = {"created": self.created, "source": self.source,
                                   "usage": {"apify_cost_usd": round(self.apify_cost_usd, 4)}}
        if self.created:
            payload |= {"slug": self.slug, "sellability_score": self.sellability_score,
                        "siret_status": self.siret_status, "opposition_list": self.opposition_list,
                        "registry_blocked": self.registry_blocked}
        else:
            payload |= {"reason": REFUSALS[self.refusal_code or "NOT_FOUND"], "existing_slug": self.existing_slug}
        return payload

    def task_payload(self) -> dict[str, Any]:
        """Journal agent_tasks : des codes et des nombres seulement (ni extrait d'avis, ni nom de personne)."""
        return {"source": self.source, "outcome": "CREATED" if self.created else "REFUSED",
                "refusal_code": self.refusal_code, "sellability_score": self.sellability_score,
                "audit_score": self.audit_score, "siret_status": self.siret_status, "has_old_site": self.has_old_site,
                "opposition_list": self.opposition_list, "registry_blocked": self.registry_blocked,
                "reviews": self.reviews, "photos": self.photos,
                "usage": {"apify_cost_usd": round(self.apify_cost_usd, 4)}}


async def search_place_candidates(name: str, city: str) -> tuple[list[MapsPlace], float]:
    """Recherche synchrone de fiches Google (5 au plus, sans avis ni photos) : (lieux, coût Apify en USD)."""
    settings = get_settings()
    if settings.apify_api_token is None:
        raise RuntimeError("VITRO_APIFY_API_TOKEN manquant dans .env")
    result = await search_places(
        token=settings.apify_api_token.get_secret_value(),
        actor_id=settings.apify_gmaps_actor_id,
        query=name,
        location=f"{city}, France",
        max_places=MAX_PLACE_CANDIDATES,
        max_reviews=0,
        max_images=0,
        max_charge_usd=settings.hunter_max_charge_usd,
    )
    places = [p for p in result.places if p.place_id][:MAX_PLACE_CANDIDATES]
    return places, result.cost_usd


async def _assess_manual(
    place: MapsPlace, niche: str, source: ManualSource, http: httpx.AsyncClient, pagespeed_key: str | None
) -> tuple[dict[str, Any], SiretStatus, int | None, str | None, str | None] | str:
    """(infos légales, statut du SIRET, score PageSpeed, ancien site, SIREN en opposition au registre) ou un code de refus.

    Contrairement au Hunter, ni un site correct ni l'absence de clé PageSpeed ne refusent : l'ancien site est gardé
    avec son score s'il est mesurable. Un SIRET introuvable ou incertain donne une fiche « à vérifier » sans SIRET."""
    audit_score: int | None = None
    old_site: str | None = None
    if has_real_website(place.website):
        old_site = place.website
        if pagespeed_key:
            try:
                audit_score = await pagespeed.mobile_score(http, place.website or "", pagespeed_key)
            except pagespeed.PageSpeedError as exc:
                logger.warning("Audit PageSpeed impossible pour un ajout manuel : %s", type(exc).__name__)

    fallback_legal: dict[str, Any] = {
        "company_name": display_name(place.title)[:160], "siret": None,
        "head_office_address": clean_address(place.address or place.street or ""), "director": None,
    }
    try:
        match, how = await _find_company(place, niche, http)
    except recherche_entreprises.EntreprisesApiError as exc:
        logger.warning("Recherche d'Entreprises indisponible pour un ajout manuel : %s", type(exc).__name__)
        # Registre illisible : opposition éventuelle inconnue. Refus pour un ajout MANUAL, fiche « à vérifier » sinon.
        return "REGISTRY_UNAVAILABLE" if source == "MANUAL" else (fallback_legal, "TO_VERIFY", audit_score, old_site, None)
    if match is None:
        logger.info("Ajout manuel : SIRET non retenu (%s)", how)
        return fallback_legal, "TO_VERIFY", audit_score, old_site, None
    if registry_refusal(match.company) is not None:
        if source == "MANUAL":
            return "REGISTRY"
        # INBOUND : le commerçant a écrit, la fiche est créée mais sans données du registre et sans SIRET ;
        # « à vérifier » interdit tout SMS automatique. Le SIREN est renvoyé pour être inscrit en opposition.
        return fallback_legal, "TO_VERIFY", audit_score, old_site, str(match.company.get("siren") or "")
    return company_legal(match), match.siret_status, audit_score, old_site, None


async def add_business(
    place_id: str,
    niche: str,
    source: ManualSource,
    contact_request_id: str | None = None,
    *,
    db: AsyncClient | None = None,
) -> AddBusinessReport:
    """Crée (statut SCRAPED) le commerce choisi par le fondateur, après les mêmes contrôles que le Hunter.

    Refus : fiche fermée / hors France / sans téléphone, déjà en base, liste d'opposition ou registre (MANUAL).
    INBOUND : l'opposition ne bloque pas la création (le commerçant a écrit) ; elle continue de bloquer toute
    prospection automatique (liste d'opposition relue par Outreach, SIRET « à vérifier »). Aucun seuil de score,
    aucune génération automatique."""
    settings = get_settings()
    if settings.apify_api_token is None:
        raise RuntimeError("VITRO_APIFY_API_TOKEN manquant dans .env")
    if (contact_request_id is not None) != (source == "INBOUND"):
        raise ValueError("contact_request_id est exigé pour une source INBOUND, et seulement pour elle")
    db = db or await get_supabase()
    await get_agent_profile(db, "HUNTER")  # lève si l'agent est désactivé
    report = AddBusinessReport(place_id=place_id, source=source)

    # Avant toute dépense Apify : migration 034 appliquée ? commerce connu ? opposition sur la fiche ?
    try:
        await db.table("businesses").select("lead_source, contact_request_id").limit(1).execute()
    except Exception as exc:
        if is_missing_column_error(exc):
            raise ManualAddSetupError(MIGRATION_034_HINT) from exc
        raise
    if contact_request_id is not None:
        # Le QG relit déjà le message, mais le backend ne s'y fie pas : vérifié avant toute dépense Apify.
        found = (await db.table("contact_requests").select("id").eq("id", contact_request_id).limit(1).execute()).data
        if not found:
            return await _log_add(db, report.refuse("CONTACT_NOT_FOUND"))
    existing = await load_existing(db)
    slug_by_place = {row["place_id"]: row["slug"] for row in existing if row["place_id"]}
    slug_by_phone = {row["phone"]: row["slug"] for row in existing if row["phone"]}
    if place_id in slug_by_place:
        return await _log_add(db, report.refuse("ALREADY_KNOWN", slug_by_place[place_id]))
    opted_out = await load_do_not_contact(db)
    await opted_out.prepare(db, place_ids=[place_id])
    opposed = opted_out.blocks(place_id=place_id)
    if opposed and source == "MANUAL":
        return await _log_add(db, report.refuse("DNC"))

    result = await fetch_place_photos(
        token=settings.apify_api_token.get_secret_value(),
        actor_id=settings.apify_gmaps_actor_id,
        place_ids=[place_id],
        max_reviews=MAX_REVIEWS_KEPT,
        max_images=MAX_PHOTOS_KEPT,
        max_charge_usd=settings.hunter_max_charge_usd,
    )
    report.apify_cost_usd = result.cost_usd
    place = next((p for p in result.places if p.place_id == place_id), None)
    if place is None:
        return await _log_add(db, report.refuse("NOT_FOUND"))

    phone = normalize_phone(place.phone)
    if (basic := basic_refusal(place, phone)) is not None:
        return await _log_add(db, report.refuse(_BASIC_REFUSAL_CODES.get(basic, "INCOMPLETE")))
    if phone in slug_by_phone:
        return await _log_add(db, report.refuse("ALREADY_KNOWN", slug_by_phone[phone]))
    await opted_out.prepare(db, phones=[phone], place_ids=[place_id])
    opposed = opted_out.blocks(phone=phone, place_id=place_id)
    if opposed and source == "MANUAL":
        return await _log_add(db, report.refuse("DNC"))

    pagespeed_key = settings.pagespeed_api_key.get_secret_value() if settings.pagespeed_api_key else None
    async with httpx.AsyncClient(headers={"User-Agent": f"{settings.brand_token}-Hunter/0.1"}) as http:
        assessed = await _assess_manual(place, niche, source, http, pagespeed_key)
    if isinstance(assessed, str):
        return await _log_add(db, report.refuse(assessed))
    legal, siret_status, audit_score, old_site, registry_siren = assessed
    registry_blocked = registry_siren is not None
    if registry_blocked:
        # Décision du 10/12/2026 : l'opposition du registre est inscrite durablement (OPT_OUT sur le SIREN et la fiche),
        # avant la création : si l'écriture échoue, rien n'est créé. Le fondateur peut toujours répondre lui-même.
        await record_opt_out(db, siren=registry_siren, place_id=place_id)

    # SIREN trouvé : la liste d'opposition vaut pour toute l'entreprise.
    siret = legal.get("siret")
    if siret and await opted_out.check(db, siret=siret, phone=phone, place_id=place_id):
        opposed = True
        if source == "MANUAL":
            return await _log_add(db, report.refuse("DNC"))

    try:
        raw = build_raw_business(place, niche, legal)
    except ValueError:  # ValidationError hérite de ValueError
        return await _log_add(db, report.refuse("INCOMPLETE"))

    slug = unique_slug(raw.name, raw.city, {row["slug"] for row in existing})
    slow_or_no_site = old_site is None or (audit_score is not None and audit_score < SLOW_SITE_MAX)
    score = sellability_score(place, slow_or_no_site)
    row = business_row(raw, niche, slug, audit_score, old_site, score, siret_status)
    row |= {"lead_source": source, "contact_request_id": contact_request_id}
    report.business_id = await insert_business(db, row, hint=MIGRATION_034_HINT)
    report.slug, report.sellability_score, report.audit_score = slug, score, audit_score
    report.siret_status, report.has_old_site = siret_status, old_site is not None
    report.opposition_list, report.registry_blocked = opposed, registry_blocked
    report.reviews, report.photos = len(raw.reviews), len(raw.photos)
    if siret_status == "TO_VERIFY":
        logger.warning("%s : SIRET à vérifier (ajout %s)", slug, source)
    return await _log_add(db, report)


async def _log_add(db: AsyncClient, report: AddBusinessReport) -> AddBusinessReport:
    """Journal de l'ajout dans agent_tasks (EXECUTED, codes et nombres seulement)."""
    row: dict[str, Any] = {"agent_name": "HUNTER", "action_type": "ADD_BUSINESS", "status": "EXECUTED",
                           "payload": report.task_payload()}
    if report.business_id is not None:
        row["business_id"] = report.business_id
    await db.table("agent_tasks").insert(row).execute()
    return report


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    parser = argparse.ArgumentParser(description="Trouve des commerces sans site et les enregistre (SCRAPED).")
    parser.add_argument("niche", help="métier recherché, ex. boulangerie")
    parser.add_argument("city", help="ville, ex. Lyon")
    parser.add_argument("--max", type=int, default=10, help="nombre de lieux Google Maps (défaut 10)")
    parser.add_argument("--generate", action="store_true", help="enchaîne le Copywriter sur les commerces retenus")
    args = parser.parse_args()

    report = asyncio.run(run_hunter(args.niche, args.city, args.max, generate=args.generate))
    print(f"\n{report.query} : {report.found} trouvés, {len(report.saved)} retenus, coût Apify ~{report.apify_cost_usd:.3f} $")
    for slug in report.saved:
        extra = " [SIRET à vérifier]" if slug in report.siret_to_verify else ""
        print(f"  + {slug} (score {report.scores.get(slug, '?')}/100){extra}")
    for item in report.not_generated:
        print(f"  ~ {item['slug']} non généré : {item['reason']}")
    for item in report.skipped:
        print(f"  - {item['name']} : {item['reason']}")


if __name__ == "__main__":
    main()
