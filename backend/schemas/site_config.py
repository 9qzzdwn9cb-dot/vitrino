"""Contrat de données ``site_config`` (colonne JSONB ``businesses.site_config``).

Toute génération (Copywriter) ou modification (Concierge) d'un site DOIT passer
par ``SiteConfig.model_validate`` / ``model_validate_json`` avant écriture en base.

- Mode strict : aucune coercition de type (``"4.8"`` n'est pas un float).
- ``extra="forbid"`` : tout champ inconnu est rejeté.
- Champs Python en snake_case, JSON en camelCase (contrat du CLAUDE.md §4) ;
  ``model_dump()`` / ``model_dump_json()`` sortent directement en camelCase.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date
from typing import Annotated, Literal
from urllib.parse import quote, urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pydantic.alias_generators import to_camel

# -----------------------------------------------------------------------------
# Types de base
# -----------------------------------------------------------------------------


def _text(max_length: int) -> type[str]:
    """Texte non vide, espaces superflus retirés, longueur bornée (rendu mobile)."""
    return Annotated[  # type: ignore[return-value]
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=max_length)
    ]


HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9A-Fa-f]{6}$")]


def _check_https_url(value: str) -> str:
    parts = urlsplit(value)
    if parts.scheme != "https" or not parts.netloc:
        raise ValueError("doit être une URL https:// absolue")
    return value


HttpsUrl = Annotated[str, StringConstraints(max_length=2048), AfterValidator(_check_https_url)]

_GOOGLE_MAPS_HOSTS = frozenset({"www.google.com", "google.com", "maps.google.com", "www.google.fr", "google.fr"})


def _check_google_maps_embed(value: str) -> str:
    parts = urlsplit(value)
    if parts.hostname not in _GOOGLE_MAPS_HOSTS or not parts.path.startswith("/maps"):
        raise ValueError("doit être une URL Google Maps (https://www.google.com/maps/...)")
    return value


GoogleMapsEmbedUrl = Annotated[HttpsUrl, AfterValidator(_check_google_maps_embed)]

_TEL_RE = re.compile(r"^tel:\+?[0-9]{6,15}$")
_MAILTO_RE = re.compile(r"^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$")


def _check_cta_link(value: str) -> str:
    if _TEL_RE.match(value) or _MAILTO_RE.match(value):
        return value
    if value.startswith("https://"):
        return _check_https_url(value)
    raise ValueError("doit être un lien tel:+33..., mailto:... ou https://...")


CtaLink = Annotated[str, StringConstraints(max_length=2048), AfterValidator(_check_cta_link)]


def _check_siret(value: str) -> str:
    """SIRET : 14 chiffres + clé de Luhn (exception La Poste, SIREN 356000000)."""
    if not re.fullmatch(r"[0-9]{14}", value):
        raise ValueError("le SIRET doit contenir exactement 14 chiffres")
    if value.startswith("356000000"):
        valid = sum(int(d) for d in value) % 5 == 0
    else:
        total = 0
        for i, char in enumerate(reversed(value)):
            digit = int(char)
            if i % 2 == 1:
                digit *= 2
                if digit > 9:
                    digit -= 9
            total += digit
        valid = total % 10 == 0
    if not valid:
        raise ValueError("SIRET invalide (clé de contrôle incorrecte)")
    return value


Siret = Annotated[str, AfterValidator(_check_siret)]

_E164_RE = re.compile(r"^\+[1-9][0-9]{7,14}$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _check_contact(value: str) -> str:
    if _E164_RE.match(value) or (_EMAIL_RE.match(value) and len(value) <= 254):
        return value
    raise ValueError("doit être un téléphone au format international (+33…) ou un email")


# Contact de l'éditeur (obligation LCEN) : téléphone E.164 ou email.
Contact = Annotated[str, AfterValidator(_check_contact)]


# -----------------------------------------------------------------------------
# Modèles
# -----------------------------------------------------------------------------


class _VitroModel(BaseModel):
    model_config = ConfigDict(
        strict=True,
        extra="forbid",
        alias_generator=to_camel,
        validate_by_alias=True,
        validate_by_name=True,
        serialize_by_alias=True,
        str_strip_whitespace=True,
    )


class Theme(_VitroModel):
    primary_color: HexColor
    secondary_color: HexColor
    font_style: Literal["modern", "classic", "bold"]


class Hero(_VitroModel):
    headline: _text(90)
    subheadline: _text(200)
    cta_text: _text(30)
    cta_link: CtaLink
    hero_image: HttpsUrl
    # Texte alternatif (accessibilité) ; absent pour les anciens sites et l'image de secours.
    hero_image_alt: _text(140) | None = None


class FocalPoint(_VitroModel):
    """Point focal d'une photo (pourcentages, 50/50 = centre) pour le recadrage ``object-position``."""

    x: int = Field(ge=0, le=100)
    y: int = Field(ge=0, le=100)


MAX_FOCAL_POINTS = 45  # 1 hero + 12 galerie + 30 catalogue, avec une marge nulle sur les doublons


class Review(_VitroModel):
    author: _text(80)
    text: _text(600)


class SocialProof(_VitroModel):
    rating: float = Field(ge=0, le=5)
    review_count: int = Field(ge=0)
    featured_reviews: list[Review] = Field(default_factory=list, max_length=6)


class ServiceItem(_VitroModel):
    name: _text(80)
    # Optionnels : certaines prestations sont "sur devis" ou sans description.
    price: _text(30) | None = None
    description: _text(240) | None = None
    # Photo du produit (copiée dans le stockage Vitro), si le commerce en a une.
    image: HttpsUrl | None = None


class GalleryImage(_VitroModel):
    """Photo réelle du commerce (ancien site ou fiche Google), copiée dans le stockage Vitro."""

    url: HttpsUrl
    alt: _text(140)


class PracticalInfo(_VitroModel):
    hours: list[_text(60)] = Field(min_length=1, max_length=14)
    address: _text(200)
    google_maps_embed_url: GoogleMapsEmbedUrl


class Legal(_VitroModel):
    company_name: _text(160)
    siret: Siret
    address: _text(200)
    contact: Contact
    # Directeur de la publication (dirigeant). Absent : « le représentant légal ».
    publication_director: _text(120) | None = None


# -----------------------------------------------------------------------------
# Mise en page v2 : archétype + sections ordonnées (tout est optionnel, v1 inchangée)
# -----------------------------------------------------------------------------

Archetype = Literal["artisanal-warm", "editorial-chic", "clinical-calm", "bold-craft", "modern-bistro"]

# Compositions de page conçues (coiffure/beauté) : le site affiche une page dédiée au lieu de la pile de sections.
Composition = Literal["salon-nuancier", "salon-quartier", "boulangerie-ardoise", "boulangerie-mie"]

# « Ce que les clients répètent » : courts extraits d'avis vérifiés par le code (le site ajoute les guillemets).
MAX_HIGHLIGHTS = 3
MAX_HIGHLIGHT_CHARS = 40
MAX_HIGHLIGHT_WORDS = 5
_QUOTE_CHARS = frozenset('«»"\u201c\u201d\u201e\u201f')


def _check_highlight(value: str) -> str:
    if len(value) < 3:
        raise ValueError("un extrait doit faire au moins 3 caractères")
    if any(c in _QUOTE_CHARS for c in value):
        raise ValueError("un extrait ne contient pas de guillemets (le site les ajoute)")
    if len(value.split()) > MAX_HIGHLIGHT_WORDS:
        raise ValueError(f"un extrait fait au plus {MAX_HIGHLIGHT_WORDS} mots")
    return value


Highlight = Annotated[_text(MAX_HIGHLIGHT_CHARS), AfterValidator(_check_highlight)]

MAX_SECTIONS = 10
MIN_GALLERY_PHOTOS = 3
MIN_BEFORE_AFTER_PHOTOS = 4
MIN_PHOTO_CARDS = 3


class HeaderSection(_VitroModel):
    type: Literal["header"] = "header"
    variant: Literal["minimal-sticky", "centered-editorial", "top-bar-status"]


class HeroSection(_VitroModel):
    type: Literal["hero"] = "hero"
    variant: Literal["split-image", "full-bleed-overlay", "compact-typographic"]


class CatalogSection(_VitroModel):
    type: Literal["catalog"] = "catalog"
    variant: Literal["price-list", "photo-cards", "service-pillars"]


class GallerySection(_VitroModel):
    type: Literal["gallery"] = "gallery"
    variant: Literal["carousel-swipe", "masonry-grid", "before-after"]


class TestimonialsSection(_VitroModel):
    __test__ = False  # n'est pas une classe de test pour pytest

    type: Literal["testimonials"] = "testimonials"
    variant: Literal["carousel", "cards-grid", "single-highlight"]


class PracticalInfoSection(_VitroModel):
    type: Literal["practical_info"] = "practical_info"
    variant: Literal["standard"]


class FlashBannerSection(_VitroModel):
    type: Literal["flash_banner"] = "flash_banner"
    variant: Literal["strip"]


class FaqSection(_VitroModel):
    type: Literal["faq"] = "faq"
    variant: Literal["accordion", "list"]


class QuoteRequestSection(_VitroModel):
    type: Literal["quote_request"] = "quote_request"
    variant: Literal["standard"]


Section = Annotated[
    FlashBannerSection | HeaderSection | HeroSection | CatalogSection | GallerySection | TestimonialsSection
    | FaqSection | QuoteRequestSection | PracticalInfoSection,
    Field(discriminator="type"),
]

MAX_FAQ_ITEMS = 8
MAX_QUOTE_SERVICES = 8
MIN_FAQ_ITEMS = 3
MAX_BANNER_DAYS = 60
_ISO_DATE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def parse_iso_date(value: str) -> date:
    """``YYYY-MM-DD`` strict, date calendaire valide (29 février seulement les années bissextiles)."""
    if not _ISO_DATE_RE.match(value):
        raise ValueError("doit être une date au format AAAA-MM-JJ")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("n'est pas une date calendaire valide") from exc


def _check_iso_date(value: str) -> str:
    parse_iso_date(value)
    return value


IsoDate = Annotated[str, AfterValidator(_check_iso_date)]


class FlashBanner(_VitroModel):
    """Bandeau d'information temporaire (actu, urgence, congés). Les règles liées à la date DU JOUR ne sont pas ici
    (un bandeau expiré stocké ne doit pas invalider le site) : voir ``core.layout.check_new_banner_dates``."""

    text: _text(140)
    kind: Literal["info", "urgent", "closure"]
    starts_on: IsoDate | None = None
    ends_on: IsoDate

    @model_validator(mode="after")
    def _check_period(self) -> FlashBanner:
        end = parse_iso_date(self.ends_on)
        if self.starts_on is not None:
            start = parse_iso_date(self.starts_on)
            if end < start:
                raise ValueError("ends_on doit être le même jour que starts_on ou après")
            if (end - start).days > MAX_BANNER_DAYS:
                raise ValueError(f"un bandeau dure {MAX_BANNER_DAYS} jours au maximum")
        return self


class FaqItem(_VitroModel):
    question: _text(140)
    answer: _text(500)


def check_no_control_chars(value: str) -> str:
    """Refuse tout caractère de contrôle Unicode (catégorie Cc : retour à la ligne, tabulation, NUL...)."""
    if any(unicodedata.category(c) == "Cc" for c in value):
        raise ValueError("une prestation ne peut pas contenir de retour à la ligne ni de caractère de contrôle")
    return value


class QuoteRequestConfig(_VitroModel):
    """Formulaire de demande de devis : prestations proposées dans la liste déroulante (facultatives)."""

    services: list[Annotated[_text(60), AfterValidator(check_no_control_chars)]] = Field(
        default_factory=list, max_length=MAX_QUOTE_SERVICES
    )

    @model_validator(mode="after")
    def _no_duplicates(self) -> QuoteRequestConfig:
        if len(set(self.services)) != len(self.services):
            raise ValueError("services : chaque prestation une seule fois")
        return self


MAX_REDIRECTS = 200
# Blancs de ``\s`` JavaScript (parité avec le zod), en classe explicite : le ``\s`` Python n'est pas le même.
_JS_SPACE = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
_REDIRECT_SOURCE_RE = re.compile(rf"^/[^?#{_JS_SPACE}%]*[^/?#{_JS_SPACE}%]$")
_REDIRECT_TARGET_RE = re.compile(r"^/(#(services|photos|infos|avis|faq|devis))?$")
RESERVED_EXACT_PATHS = frozenset({"/mentions-legales", "/devis", "/contact.vcf", "/styles", "/api", "/gerer"})
RESERVED_PATH_PREFIXES = ("/devis/", "/api/", "/_next/", "/gerer/")


def is_reserved_path(path: str) -> bool:
    """Chemins réservés de notre site : une ancienne URL ne peut pas les occuper."""
    return path in RESERVED_EXACT_PATHS or path.startswith(RESERVED_PATH_PREFIXES)


def is_valid_redirect_source(path: str) -> bool:
    return (
        2 <= len(path.encode("utf-16-le", "surrogatepass")) // 2 <= 512  # unités UTF-16, comme le zod
        and _REDIRECT_SOURCE_RE.fullmatch(path) is not None
        and path == path.lower()
        and not any(unicodedata.category(c) == "Cc" for c in path)
        and not is_reserved_path(path)
    )


def is_valid_redirect_target(target: str) -> bool:
    return target == "/mentions-legales" or _REDIRECT_TARGET_RE.fullmatch(target) is not None


def _check_redirects(value: dict[str, str] | None) -> dict[str, str] | None:
    if value is None:
        return value
    for source, target in value.items():
        if not is_valid_redirect_source(source):
            raise ValueError(f"redirects : ancien chemin invalide ({source[:60]!r})")
        if not is_valid_redirect_target(target):
            raise ValueError(f"redirects : destination invalide ({target[:60]!r})")
    return value

# -----------------------------------------------------------------------------
# Sous-pages (``pages``) : pour l'instant la seule page « /avis »
# -----------------------------------------------------------------------------

MAX_PAGES = 5
GOOGLE_REVIEW_HOST = "search.google.com"
GOOGLE_REVIEW_SHORT_HOST = "g.page"
_GOOGLE_PLACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,300}$")
_GOOGLE_SHORT_PATH_RE = re.compile(r"^/r/[A-Za-z0-9_-]+(/review)?/?$")


def check_google_review_url(value: str) -> str:
    """Lien « laisser un avis Google » : https uniquement, hôte EXACTEMENT ``search.google.com``
    (``/local/writereview?placeid=<non vide>``, aucun autre paramètre) ou ``g.page`` (``/r/<code>``, éventuellement
    ``/review``). Ni identifiants, ni port, ni fragment, ni espace ou caractère de contrôle, ni autre schéma."""
    if any(ord(c) <= 0x20 or ord(c) == 0x7F or c == "\\" for c in value):
        raise ValueError("ne doit contenir ni espace, ni caractère de contrôle, ni antislash")
    if not value.startswith("https://"):
        raise ValueError("doit commencer par https:// (en minuscules)")
    if "#" in value:
        raise ValueError("ne doit contenir ni fragment, ni #")
    parts = urlsplit(value)
    try:
        port = parts.port
    except ValueError as exc:
        raise ValueError("port invalide") from exc
    if parts.username is not None or parts.password is not None or port is not None or parts.fragment:
        raise ValueError("ne doit contenir ni identifiants, ni port, ni fragment")
    if parts.hostname == GOOGLE_REVIEW_HOST:
        if parts.path != "/local/writereview":
            raise ValueError("le chemin doit être /local/writereview")
        query = parts.query
        if not query.startswith("placeid=") or not _GOOGLE_PLACE_ID_RE.fullmatch(query.removeprefix("placeid=")):
            raise ValueError("le seul paramètre accepté est placeid, non vide (lettres, chiffres, _ et -), en fin d'URL")
        return value
    if parts.hostname == GOOGLE_REVIEW_SHORT_HOST:
        if "?" in value or not _GOOGLE_SHORT_PATH_RE.fullmatch(parts.path):
            raise ValueError("le lien court doit être https://g.page/r/<code> (sans paramètre)")
        return value
    raise ValueError(f"l'hôte doit être exactement {GOOGLE_REVIEW_HOST} ou {GOOGLE_REVIEW_SHORT_HOST}")


GoogleReviewUrl = Annotated[str, StringConstraints(max_length=2048), AfterValidator(check_google_review_url)]


def build_google_review_url(place_id: str | None) -> str | None:
    """Lien d'avis Google reconstruit depuis ``raw_data.google_place_id`` (fonction pure, aucun appel réseau).
    None si l'identifiant est absent, vide ou ne donne pas un lien valide."""
    cleaned = (place_id or "").strip()
    if not cleaned:
        return None
    url = f"https://{GOOGLE_REVIEW_HOST}/local/writereview?placeid={quote(cleaned, safe='')}"
    try:
        return check_google_review_url(url)
    except ValueError:
        return None


ReviewsTitle = _text(60)
ReviewsIntro = _text(300)


class ReviewsPage(_VitroModel):
    """Page ``/avis`` : invite les clients à laisser un avis Google (lien + QR code sur l'affiche).

    RÈGLE GOOGLE (non négociable) : la page invite TOUS les clients de la même façon. Il ne faut JAMAIS ajouter ici (ni
    dans un module, ni dans le template) un champ qui trie, filtre ou oriente les clients selon leur satisfaction
    (« content / pas content », note préalable, etc.) : c'est le « review gating », interdit par la politique d'avis de
    Google. Pas non plus de contrepartie offerte contre un avis.
    """

    kind: Literal["reviews"] = "reviews"
    slug: Literal["avis"] = "avis"
    title: ReviewsTitle
    intro: ReviewsIntro | None = None
    google_review_url: GoogleReviewUrl


SubPage = Annotated[ReviewsPage, Field(discriminator="kind")]  # une union dès qu'un 2e type de page existera


class SiteConfig(_VitroModel):
    theme: Theme
    hero: Hero
    social_proof: SocialProof
    services_or_menu: list[ServiceItem] = Field(min_length=1, max_length=30)
    gallery: list[GalleryImage] = Field(default_factory=list, max_length=12)
    practical_info: PracticalInfo
    legal: Legal
    # v2 (facultatif) : style, accent et ordre d'affichage. Absents = mise en page v1.
    archetype: Archetype | None = None
    accent_color: HexColor | None = None
    sections: list[Section] | None = None
    # Composition de page conçue (facultatif, exige un archetype) et extraits d'avis vérifiés qu'elle affiche.
    composition: Composition | None = None
    highlights: list[Highlight] | None = Field(default=None, max_length=MAX_HIGHLIGHTS)
    # Bandeau temporaire et questions fréquentes (facultatifs, rétrocompatibles).
    flash_banner: FlashBanner | None = None
    faq: list[FaqItem] | None = Field(default=None, max_length=MAX_FAQ_ITEMS)
    # Formulaire de devis (facultatif) : les prestations proposées ; la section quote_request l'affiche.
    quote_request: QuoteRequestConfig | None = None
    # Redirections 301 de l'ancien site (ancien chemin normalisé -> destination interne), pour le SEO.
    redirects: Annotated[dict[str, str], AfterValidator(_check_redirects)] | None = Field(
        default=None, max_length=MAX_REDIRECTS
    )

    # Sous-pages (facultatif) : /avis. Servies sous le même tag de cache que l'accueil.
    pages: list[SubPage] | None = Field(default=None, max_length=MAX_PAGES)

    # Point focal des photos (clé = URL de l'image). Les clés sans image utilisée sont retirées en silence.
    focal_points: dict[HttpsUrl, FocalPoint] | None = Field(default=None, max_length=MAX_FOCAL_POINTS)

    @model_validator(mode="after")
    def _clean_focal_points(self) -> SiteConfig:
        if self.focal_points is None:
            return self
        used = {self.hero.hero_image, *(g.url for g in self.gallery)}
        used.update(item.image for item in self.services_or_menu if item.image is not None)
        kept = {url: point for url, point in self.focal_points.items() if url in used}
        self.focal_points = kept or None
        return self

    @model_validator(mode="after")
    def _check_composition(self) -> SiteConfig:
        if self.composition is not None and self.archetype is None:
            raise ValueError("composition exige un archetype (une composition fait partie de la mise en page v2)")
        return self

    @model_validator(mode="after")
    def _check_highlights(self) -> SiteConfig:
        if self.highlights is not None:
            folded = [h.casefold() for h in self.highlights]
            if len(set(folded)) != len(folded):
                raise ValueError("highlights : pas de doublon")
        return self

    @model_validator(mode="after")
    def _check_pages(self) -> SiteConfig:
        slugs = [page.slug for page in self.pages or []]
        if len(set(slugs)) != len(slugs):
            raise ValueError("pages : une seule page par slug")
        return self

    @model_validator(mode="after")
    def _check_sections(self) -> SiteConfig:
        sections = self.sections
        if sections is None:
            return self
        if not sections:
            raise ValueError("sections ne peut pas être vide (omettre le champ pour la mise en page par défaut)")
        if len(sections) > MAX_SECTIONS:
            raise ValueError(f"sections : {MAX_SECTIONS} sections au maximum")
        types = [section.type for section in sections]
        duplicates = sorted({t for t in types if types.count(t) > 1})
        if duplicates:
            raise ValueError(f"sections : chaque type au plus une fois (doublon : {', '.join(duplicates)})")
        for required in ("hero", "catalog", "practical_info"):
            if required not in types:
                raise ValueError(f"sections : la section « {required} » est obligatoire")
        if "flash_banner" in types:
            if types[0] != "flash_banner":
                raise ValueError("sections : le bandeau d'information (flash_banner) doit être en 1re position")
            if self.flash_banner is None:
                raise ValueError("sections : la section flash_banner exige un contenu flash_banner")
        offset = 1 if types[0] == "flash_banner" else 0
        if "header" in types and types[offset] != "header":
            raise ValueError(
                "sections : le header doit être en 1re position (juste après le bandeau d'information s'il y en a un)"
            )
        hero_index = offset + (1 if "header" in types else 0)
        if types[hero_index] != "hero":
            raise ValueError("sections : le hero doit venir juste après le header (ou en 1re position sans header)")
        if "faq" in types and len(self.faq or []) < MIN_FAQ_ITEMS:
            raise ValueError(f"sections : la FAQ exige au moins {MIN_FAQ_ITEMS} questions dans faq")
        if "quote_request" in types and types.index("quote_request") < types.index("catalog"):
            raise ValueError("sections : le formulaire de devis (quote_request) doit être placé après le catalogue")
        if self.archetype is None:
            raise ValueError("sections exige un archetype (la mise en page v2 impose un style)")
        by_type = {section.type: section for section in sections}
        gallery = by_type.get("gallery")
        if gallery is not None:
            if len(self.gallery) < MIN_GALLERY_PHOTOS:
                raise ValueError(f"sections : la galerie exige au moins {MIN_GALLERY_PHOTOS} photos")
            if gallery.variant == "before-after" and len(self.gallery) < MIN_BEFORE_AFTER_PHOTOS:
                raise ValueError(
                    f"sections : la galerie « before-after » exige au moins {MIN_BEFORE_AFTER_PHOTOS} photos"
                )
        if "testimonials" in types and not self.social_proof.featured_reviews:
            raise ValueError("sections : les témoignages exigent au moins un avis dans social_proof.featured_reviews")
        catalog = by_type["catalog"]
        if catalog.variant == "photo-cards":
            with_image = sum(1 for item in self.services_or_menu if item.image is not None)
            if with_image < MIN_PHOTO_CARDS:
                raise ValueError(
                    f"sections : le catalogue « photo-cards » exige au moins {MIN_PHOTO_CARDS} éléments avec image"
                )
        return self


def default_sections(config: SiteConfig) -> list[Section]:
    """Ordre v1 actuel (site-template ``sections.tsx``) exprimé en sections v2.

    Rendu v1 : hero à image, liste (prix), galerie en grille uniforme (``masonry-grid``) dès 3 photos,
    avis en grille de cartes, infos pratiques. Ne dépend pas de ``config.sections`` ni de ``archetype``.
    """
    sections: list[Section] = [HeroSection(variant="split-image"), CatalogSection(variant="price-list")]
    if len(config.gallery) >= MIN_GALLERY_PHOTOS:
        sections.append(GallerySection(variant="masonry-grid"))
    if config.social_proof.featured_reviews:
        sections.append(TestimonialsSection(variant="cards-grid"))
    sections.append(PracticalInfoSection(variant="standard"))
    return sections


__all__ = [
    "Archetype",
    "Composition",
    "Highlight",
    "MAX_HIGHLIGHTS",
    "MAX_HIGHLIGHT_CHARS",
    "MAX_HIGHLIGHT_WORDS",
    "FocalPoint",
    "MAX_FOCAL_POINTS",
    "GoogleReviewUrl",
    "MAX_PAGES",
    "ReviewsIntro",
    "ReviewsPage",
    "ReviewsTitle",
    "SubPage",
    "build_google_review_url",
    "check_google_review_url",
    "FaqItem",
    "FaqSection",
    "FlashBanner",
    "FlashBannerSection",
    "MAX_FAQ_ITEMS",
    "MIN_FAQ_ITEMS",
    "parse_iso_date",
    "CatalogSection",
    "GalleryImage",
    "GallerySection",
    "HeaderSection",
    "HeroSection",
    "MAX_QUOTE_SERVICES",
    "PracticalInfoSection",
    "QuoteRequestConfig",
    "QuoteRequestSection",
    "Section",
    "TestimonialsSection",
    "default_sections",
    "GalleryImage",
    "Hero",
    "Legal",
    "PracticalInfo",
    "Review",
    "ServiceItem",
    "SiteConfig",
    "SocialProof",
    "Theme",
]
