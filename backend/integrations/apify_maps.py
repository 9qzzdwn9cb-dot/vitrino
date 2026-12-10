"""Recherche Google Maps via l'actor Apify ``compass/crawler-google-places``.

Tarification (pay per event, offre FREE, vérifiée le 21/11/2026) :
0,004 $ / lieu + 0,0005 $ / avis + 0,0005 $ / image (+ 0,001 $ / filtre).
Chaque recherche est plafonnée par ``max_total_charge_usd``.

``MapsPlace`` isole le reste du code du format de sortie de l'actor.
"""

from __future__ import annotations

import asyncio
import logging
import unicodedata
from datetime import datetime
from decimal import Decimal
from typing import Any

from apify_client import ApifyClientAsync
from pydantic import BaseModel, ConfigDict, Field, field_validator

logger = logging.getLogger(__name__)

# Délai maximal accordé à l'arrêt d'un run Apify (patchable dans les tests).
ABORT_TIMEOUT_SECS = 10.0
TERMINAL_STATUSES = frozenset({"SUCCEEDED", "FAILED", "TIMED-OUT", "TIMED_OUT", "ABORTED"})


# Tarif de l'actor (offre FREE, vérifié le 21/11/2026), en USD.
PRICE_PER_PLACE = 0.004
PRICE_PER_REVIEW = 0.0005
PRICE_PER_IMAGE = 0.0005
PRICE_PER_FILTER = 0.001
PRICE_ACTOR_START = 0.0001


class MapsReview(BaseModel):
    model_config = ConfigDict(extra="ignore")

    text: str | None = None
    stars: int | None = None
    original_language: str | None = Field(default=None, alias="originalLanguage")
    published_at: datetime | None = Field(default=None, alias="publishedAtDate")


class MapsImage(BaseModel):
    """Photo de la fiche avec son auteur (option ``scrapeImageAuthors``). L'auteur ne sert qu'à reconnaître le
    propriétaire de la fiche : il n'est jamais enregistré."""

    model_config = ConfigDict(extra="ignore")

    image_url: str | None = Field(default=None, alias="imageUrl")
    author_name: str | None = Field(default=None, alias="authorName")


class MapsOpeningHours(BaseModel):
    model_config = ConfigDict(extra="ignore")

    day: str
    hours: str


class MapsPlace(BaseModel):
    """Lieu Google Maps, tel que renvoyé par l'actor (lecture tolérante)."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    place_id: str = Field(alias="placeId")
    title: str
    category: str | None = Field(default=None, alias="categoryName")
    categories: list[str] = Field(default_factory=list)
    address: str | None = None
    street: str | None = None
    postal_code: str | None = Field(default=None, alias="postalCode")
    city: str | None = None
    country_code: str | None = Field(default=None, alias="countryCode")
    phone: str | None = Field(default=None, alias="phoneUnformatted")
    website: str | None = None
    rating: float | None = Field(default=None, alias="totalScore")
    reviews_count: int = Field(default=0, alias="reviewsCount")
    images_count: int = Field(default=0, alias="imagesCount")  # photos de la fiche (même avec maxImages=0)
    permanently_closed: bool = Field(default=False, alias="permanentlyClosed")
    temporarily_closed: bool = Field(default=False, alias="temporarilyClosed")
    description: str | None = None
    opening_hours: list[MapsOpeningHours] = Field(default_factory=list, alias="openingHours")
    image_urls: list[str] = Field(default_factory=list, alias="imageUrls")
    images: list[MapsImage] = Field(default_factory=list)  # avec l'auteur ; vide si l'option est absente
    reviews: list[MapsReview] = Field(default_factory=list)
    lat: float | None = None
    lng: float | None = None
    # Format de l'actor : {"Payments": [{"Credit cards": true}, {"Cash": false}], "Parking": [...], ...}
    additional_info: dict[str, Any] = Field(default_factory=dict, alias="additionalInfo")

    @field_validator("phone", "website", "description", "address", "street", "postal_code", "city", mode="before")
    @classmethod
    def _empty_to_none(cls, value: Any) -> Any:
        return value or None

    @field_validator("images", mode="before")
    @classmethod
    def _usable_images(cls, value: Any) -> Any:
        """Format inattendu : l'élément est ignoré (jamais d'échec d'une chasse déjà payée)."""
        if not isinstance(value, list):
            return []
        return [
            {"imageUrl": item["imageUrl"], "authorName": item.get("authorName")}
            for item in value
            if isinstance(item, dict) and isinstance(item.get("imageUrl"), str)
            and isinstance(item.get("authorName"), (str, type(None)))
        ]

    @field_validator("additional_info", mode="before")
    @classmethod
    def _additional_info_dict(cls, value: Any) -> Any:
        return value if isinstance(value, dict) else {}

    @field_validator("categories", "image_urls", "reviews", "opening_hours", mode="before")
    @classmethod
    def _null_to_list(cls, value: Any) -> Any:
        return value or []

    @field_validator("reviews_count", "images_count", mode="before")
    @classmethod
    def _null_to_zero(cls, value: Any) -> Any:
        return value or 0

    @classmethod
    def from_actor_item(cls, item: dict[str, Any]) -> MapsPlace:
        location = item.get("location") or {}
        return cls.model_validate({**item, "lat": location.get("lat"), "lng": location.get("lng")})


def _fold(text: str) -> str:
    """Minuscules, sans accents ni ponctuation : « A.S Coiffure » -> « ascoiffure »."""
    ascii_text = unicodedata.normalize("NFKD", text.casefold()).encode("ascii", "ignore").decode()
    return "".join(ch for ch in ascii_text if ch.isalnum())


OWNER_PREFIX_SHARE = 0.6  # « Boulangerie du Marché » pour « Boulangerie du Marché - Lyon 9 »


def is_owner_author(author: str | None, place_title: str) -> bool:
    """Vrai si l'auteur de la photo est la fiche elle-même (Google affiche le nom du commerce pour le propriétaire).

    Égalité après normalisation, ou début du nom de la fiche quand l'auteur compte au moins deux mots et 60 % du nom :
    un client prénommé comme le commerce (« Stéphanie » pour « Chez Stéphanie ») n'est jamais pris pour le
    propriétaire. Dans le doute, la photo compte comme photo de client (2 au plus sur le site)."""
    if not author:
        return False
    a, t = _fold(author), _fold(place_title)
    if not a or not t:
        return False
    if a == t:
        return True
    return len(author.split()) >= 2 and t.startswith(a) and len(a) >= OWNER_PREFIX_SHARE * len(t)


def place_photos(place: MapsPlace) -> list[tuple[str, bool]]:
    """Photos HTTPS de la fiche, sans doublon : ``(url, publiée par le propriétaire)``, celles du propriétaire
    d'abord (ordre de Google conservé). Sans auteurs (option absente), toutes comptent comme photos de clients."""
    seen: set[str] = set()
    owner: list[tuple[str, bool]] = []
    others: list[tuple[str, bool]] = []
    for image in place.images:
        url = image.image_url or ""
        if url.startswith("https://") and url not in seen:
            seen.add(url)
            if is_owner_author(image.author_name, place.title):
                owner.append((url, True))
            else:
                others.append((url, False))
    for url in place.image_urls:
        if url.startswith("https://") and url not in seen:
            seen.add(url)
            others.append((url, False))
    return owner + others


MAX_AMENITIES = 10
MAX_AMENITY_CHARS = 80
# Mots-clés (sans accents, minuscules) du nom de section Google, en français ou en anglais.
_AMENITY_SECTIONS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("payments", ("paiement", "payment")),
    ("accessibility", ("accessib",)),
    ("parking", ("parking", "stationnement")),
)


def _checked_labels(entries: Any) -> list[str]:
    """Libellés à ``true`` d'une section : liste de ``{libellé: bool}`` (format de l'actor) ou dict ``{libellé: bool}``."""
    pairs: list[tuple[Any, Any]] = []
    if isinstance(entries, dict):
        pairs = list(entries.items())
    elif isinstance(entries, list):
        for entry in entries:
            if isinstance(entry, dict):
                pairs.extend(entry.items())
    labels: list[str] = []
    for label, flag in pairs:
        if flag is True and isinstance(label, str):
            text = label.strip()
            if text and len(text) <= MAX_AMENITY_CHARS and text not in labels:
                labels.append(text)
    return labels[:MAX_AMENITIES]


def extract_amenities(additional_info: dict[str, Any]) -> dict[str, list[str]] | None:
    """Paiements / accessibilité / parking cochés dans ``additionalInfo`` ; None si rien d'exploitable."""
    found: dict[str, list[str]] = {}
    for section, entries in additional_info.items():
        name = unicodedata.normalize("NFKD", str(section).casefold()).encode("ascii", "ignore").decode()
        for key, keywords in _AMENITY_SECTIONS:
            if any(word in name for word in keywords):
                merged = [*found.get(key, []), *_checked_labels(entries)]
                found[key] = list(dict.fromkeys(merged))[:MAX_AMENITIES]
                break
    found = {key: labels for key, labels in found.items() if labels}
    return found or None


class MapsSearchResult(BaseModel):
    places: list[MapsPlace]
    cost_usd: float
    run_id: str


async def _abort_run(client: Any, run_id: str) -> None:
    """Arrête le run chez Apify, protégé de l'annulation et borné dans le temps ; n'échoue jamais."""
    try:
        await asyncio.wait_for(asyncio.shield(client.run(run_id).abort()), ABORT_TIMEOUT_SECS)
        logger.warning("Run Apify %s arrêté", run_id)
    except (Exception, asyncio.CancelledError):  # noqa: BLE001 - l'exception d'origine prime
        logger.exception("Échec de l'arrêt du run Apify %s", run_id)


async def _wait_or_abort(client: Any, run_id: str) -> dict[str, Any] | None:
    """Attend la fin du run ; si l'attente est interrompue (annulation, timeout, erreur), arrête le run puis re-lève."""
    run: dict[str, Any] | None = None
    try:
        while True:
            run = await client.run(run_id).wait_for_finish()
            if run is None or run.get("status") in TERMINAL_STATUSES:
                return run
    except BaseException:
        if run is None or run.get("status") not in TERMINAL_STATUSES:
            await _abort_run(client, run_id)
        raise


# Apify refuse un plafond de dépense par run inférieur à 0,50 $ (erreur 400 constatée le 09/12/2026).
APIFY_MIN_CHARGE_USD = 0.50


async def search_places(
    *,
    token: str,
    actor_id: str,
    query: str,
    location: str,
    max_places: int,
    max_reviews: int = 30,
    max_images: int = 12,
    max_charge_usd: float = 0.50,
    client: Any | None = None,
) -> MapsSearchResult:
    """Lance une recherche Google Maps et renvoie les lieux trouvés (ouverts, en France)."""
    client = client if client is not None else ApifyClientAsync(token)
    started = await client.actor(actor_id).start(
        run_input={
            "searchStringsArray": [query],
            "locationQuery": location,
            "language": "fr",
            "countryCode": "fr",
            "maxCrawledPlacesPerSearch": max_places,
            "maxReviews": max_reviews,
            "reviewsSort": "mostRelevant",
            # RGPD : aucune donnée personnelle des auteurs d'avis (nom, photo, profil).
            "scrapeReviewsPersonalData": False,
            "maxImages": max_images,
            # Auteur de chaque photo (même tarif) : seul moyen de reconnaître celles du propriétaire de la fiche.
            "scrapeImageAuthors": True,
            "skipClosedPlaces": True,
        },
        max_total_charge_usd=Decimal(str(max(max_charge_usd, APIFY_MIN_CHARGE_USD))),
        timeout_secs=900,
    )
    run = await _wait_or_abort(client, started["id"])
    if run is None or run.get("status") != "SUCCEEDED":
        raise RuntimeError(f"Recherche Apify en échec : {run.get('status') if run else 'aucun run'}")

    items = (await client.dataset(run["defaultDatasetId"]).list_items()).items
    finished = await client.run(run["id"]).get() or run
    places = [MapsPlace.from_actor_item(item) for item in items]
    # Apify peut ne pas avoir fini de comptabiliser usageTotalUsd à la fin du run (constaté :
    # 0,0002 $ annoncés pour 1 lieu + avis + photos). On retient le plus élevé entre le montant
    # annoncé et le coût recalculé depuis le tarif : le budget n'est jamais sous-estimé.
    return MapsSearchResult(
        places=places,
        cost_usd=max(float(finished.get("usageTotalUsd") or 0.0), estimate_cost_usd(places)),
        run_id=run["id"],
    )


def estimate_cost_usd(places: list[MapsPlace]) -> float:
    """Coût d'un run d'après le tarif pay-per-event (lieux, avis, images réellement récupérés)."""
    reviews = sum(len(p.reviews) for p in places)
    images = sum(max(len(p.image_urls), len(p.images)) for p in places)
    return round(
        PRICE_ACTOR_START + len(places) * PRICE_PER_PLACE + reviews * PRICE_PER_REVIEW + images * PRICE_PER_IMAGE
        + len(places) * PRICE_PER_FILTER,  # filtre skipClosedPlaces
        4,
    )


MAX_REFRESH_PLACES = 10


async def fetch_place_photos(
    *,
    token: str,
    actor_id: str,
    place_ids: list[str],
    max_images: int = 12,
    max_reviews: int = 30,
    max_charge_usd: float = APIFY_MIN_CHARGE_USD,
    client: Any | None = None,
) -> MapsSearchResult:
    """Relit les photos (avec auteurs) et les avis de fiches déjà connues, par identifiant Google. 10 fiches au plus."""
    if not place_ids or len(place_ids) > MAX_REFRESH_PLACES:
        raise ValueError(f"1 à {MAX_REFRESH_PLACES} identifiants de fiche")
    client = client if client is not None else ApifyClientAsync(token)
    started = await client.actor(actor_id).start(
        run_input={
            "placeIds": place_ids,
            "language": "fr",
            "maxReviews": max_reviews,
            "reviewsSort": "mostRelevant",
            "scrapeReviewsPersonalData": False,
            "maxImages": max_images,
            "scrapeImageAuthors": True,
        },
        max_total_charge_usd=Decimal(str(max(max_charge_usd, APIFY_MIN_CHARGE_USD))),
        timeout_secs=600,
    )
    run = await _wait_or_abort(client, started["id"])
    if run is None or run.get("status") != "SUCCEEDED":
        raise RuntimeError(f"Relecture Apify en échec : {run.get('status') if run else 'aucun run'}")
    items = (await client.dataset(run["defaultDatasetId"]).list_items()).items
    finished = await client.run(run["id"]).get() or run
    places = [MapsPlace.from_actor_item(item) for item in items]
    images = sum(max(len(p.image_urls), len(p.images)) for p in places)
    reviews = sum(len(p.reviews) for p in places)
    estimate = round(
        PRICE_ACTOR_START + len(places) * PRICE_PER_PLACE + images * PRICE_PER_IMAGE + reviews * PRICE_PER_REVIEW, 4
    )
    return MapsSearchResult(
        places=places, cost_usd=max(float(finished.get("usageTotalUsd") or 0.0), estimate), run_id=run["id"]
    )
