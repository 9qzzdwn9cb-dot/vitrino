"""Données brutes d'un commerce (colonne JSONB ``businesses.raw_data``).

Produites par l'agent Hunter (Google Maps via Apify + API Recherche d'Entreprises),
consommées par le Copywriter. Ce sont des FAITS : le Copywriter les recopie
tels quels dans le site et ne les fait jamais réécrire par le LLM.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from schemas.site_config import HttpsUrl, Siret

_Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
_E164 = Annotated[str, StringConstraints(pattern=r"^\+[1-9][0-9]{7,14}$")]
_Email = Annotated[str, StringConstraints(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)]


class _RawModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)


class RawReview(_RawModel):
    author: _Text
    text: _Text
    rating: int | None = Field(default=None, ge=1, le=5)


class RawService(_RawModel):
    """Prestation ou produit réellement listé par le commerce (menu Google, site actuel…)."""

    name: _Text
    price: _Text | None = None  # ex. "1,30 €" — jamais inventé
    description: _Text | None = None
    image: HttpsUrl | None = None  # photo du produit sur l'ancien site (copiée dans notre stockage)


class RawLegal(_RawModel):
    company_name: _Text
    # None : SIRET introuvable ou incertain lors d'un ajout manuel (fiche « à vérifier ») ; le Copywriter refuse
    # alors de générer tant qu'il n'est pas renseigné (mentions légales obligatoires).
    siret: Siret | None = None
    head_office_address: _Text
    director: _Text | None = None  # dirigeant (API Recherche d'Entreprises)


PhotoKind = Literal[
    "produit", "plat", "vitrine", "interieur", "equipe", "realisation", "ambiance", "logo", "texte", "autre"
]


class MediaPhoto(_RawModel):
    """Photo retenue, déjà copiée dans le stockage public Vitro."""

    url: HttpsUrl  # URL publique dans notre stockage
    source: Literal["SITE", "GOOGLE", "UPLOAD"]  # UPLOAD : photo fournie par le commerçant
    source_url: Annotated[str, StringConstraints(max_length=2048)]
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    quality: int = Field(ge=1, le=5)
    kind: PhotoKind
    alt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=140)]
    html_alt: Annotated[str, StringConstraints(max_length=300)] | None = None  # attribut alt d'origine
    watermark_suspect: bool = False  # la vision a vu un filigrane/une signature : jamais appliquée sans le fondateur
    by_owner: bool = False  # photo Google publiée par le propriétaire de la fiche (sinon : photo d'un client)
    # Couleur vive dominante (#rrggbb), source de l'accent du site ; absente des photos analysées avant le 09/12/2026.
    color: Annotated[str, StringConstraints(pattern=r"^#[0-9a-f]{6}$")] | None = None


class OldPage(_RawModel):
    """Page de l'ancien site (chemin normalisé, titre ou libellé de lien) : sert aux redirections 301."""

    path: Annotated[str, StringConstraints(min_length=2, max_length=512)]
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None


class SiteMaterial(_RawModel):
    """Matériel récupéré sur l'ancien site (et Google) : photos et produits, calculé une seule fois."""

    extracted_at: str  # ISO 8601 UTC
    source_url: str | None = None
    pages_read: int = Field(default=0, ge=0)
    booking_url: HttpsUrl | None = None  # 1er lien de réservation en ligne trouvé sur l'ancien site
    photos: list[MediaPhoto] = Field(default_factory=list, max_length=30)
    services: list[RawService] = Field(default_factory=list, max_length=30)
    errors: list[Annotated[str, StringConstraints(max_length=300)]] = Field(default_factory=list, max_length=20)
    # Photos Google jugées inutilisables par la vision (filigrane, qualité, type) : jamais reprises en repli du hero.
    google_rejected: int = Field(default=0, ge=0)
    old_pages: list[OldPage] = Field(default_factory=list, max_length=300)  # pages connues de l'ancien site


class Amenities(_RawModel):
    """Services déclarés sur la fiche Google (``additionalInfo``) : seuls les libellés cochés, texte tel que fourni."""

    payments: list[_Text] = Field(default_factory=list, max_length=10)
    accessibility: list[_Text] = Field(default_factory=list, max_length=10)
    parking: list[_Text] = Field(default_factory=list, max_length=10)


class RawBusiness(_RawModel):
    name: _Text
    niche: _Text  # ex. "boulangerie", "coiffeur"
    city: _Text
    postal_code: Annotated[str, StringConstraints(pattern=r"^[0-9]{5}$")] | None = None
    address: _Text
    google_place_id: _Text | None = None  # dédoublonnage entre deux recherches
    phone: _E164 | None = None
    email: _Email | None = None
    website: HttpsUrl | None = None
    external_booking_url: HttpsUrl | None = None  # Planity, Doctolib, Treatwell, Zenchef, TheFork (Hunter)
    description: _Text | None = None  # description Google, si présente
    categories: list[_Text] = Field(default_factory=list, max_length=10)
    opening_hours: list[_Text] = Field(default_factory=list, max_length=14)  # lignes prêtes à afficher
    rating: float | None = Field(default=None, ge=0, le=5)
    review_count: int = Field(default=0, ge=0)
    reviews: list[RawReview] = Field(default_factory=list, max_length=50)
    photos: list[HttpsUrl] = Field(default_factory=list, max_length=20)  # photos Google, propriétaire d'abord
    # Parmi ``photos`` : celles publiées par le propriétaire de la fiche (les autres sont des photos de clients).
    owner_photos: list[HttpsUrl] = Field(default_factory=list, max_length=20)
    services: list[RawService] = Field(default_factory=list, max_length=30)
    legal: RawLegal
    material: SiteMaterial | None = None
    amenities: Amenities | None = None  # paiement, accessibilité, parking (fiche Google), sinon None
    uploads: list[MediaPhoto] = Field(default_factory=list, max_length=40)  # photos ajoutées via le Concierge
