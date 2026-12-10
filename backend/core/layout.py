"""Choix de la mise en page (site_config v2) : archétype et sections, par des règles déterministes.

Aucun LLM ici : l'archétype vient du métier, les sections viennent des DONNÉES RÉELLES du site (nombre de photos,
prix, avis), les variantes sont tirées de façon reproductible à partir d'une graine stable (le slug du commerce).
Même graine + mêmes données = même mise en page ; deux commerces différents ont des mises en page différentes.

Fonctions pures, sans accès réseau ni base.
"""

from __future__ import annotations

import copy
import hashlib
import re
import unicodedata
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final, get_args
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from schemas.site_config import (
    MIN_BEFORE_AFTER_PHOTOS,
    MIN_GALLERY_PHOTOS,
    MIN_PHOTO_CARDS,
    Archetype,
    Composition,
    MAX_BANNER_DAYS,
    MIN_FAQ_ITEMS,
    CatalogSection,
    FaqSection,
    FlashBannerSection,
    GallerySection,
    HeaderSection,
    HeroSection,
    MAX_SECTIONS,
    PracticalInfoSection,
    QuoteRequestSection,
    Section,
    SiteConfig,
    TestimonialsSection,
)

DEFAULT_ARCHETYPE: Final[Archetype] = "artisanal-warm"

# Au-delà de ce nombre d'avis Google, les témoignages passent juste après le hero (CLAUDE.md §7).
REVIEWS_BEFORE_CATALOG = 80

# Le Copywriter remplace une photo absente par une image d'illustration hébergée chez Unsplash.
FALLBACK_HERO_HOST: Final = "images.unsplash.com"

HEADER_VARIANTS: Final[tuple[str, ...]] = ("minimal-sticky", "centered-editorial", "top-bar-status")
IMAGE_HERO_VARIANTS: Final[tuple[str, ...]] = ("split-image", "full-bleed-overlay")
GALLERY_AUTO_VARIANTS: Final[tuple[str, ...]] = ("carousel-swipe", "masonry-grid")  # jamais before-after
TESTIMONIAL_VARIANTS: Final[tuple[str, ...]] = ("carousel", "cards-grid", "single-highlight")

# Variantes autorisées par type de section (source : les Literal de schemas.site_config).
SECTION_VARIANTS: Final[dict[str, tuple[str, ...]]] = {
    "header": get_args(HeaderSection.model_fields["variant"].annotation),
    "hero": get_args(HeroSection.model_fields["variant"].annotation),
    "catalog": get_args(CatalogSection.model_fields["variant"].annotation),
    "gallery": get_args(GallerySection.model_fields["variant"].annotation),
    "testimonials": get_args(TestimonialsSection.model_fields["variant"].annotation),
    "practical_info": get_args(PracticalInfoSection.model_fields["variant"].annotation),
    "faq": get_args(FaqSection.model_fields["variant"].annotation),
    "quote_request": get_args(QuoteRequestSection.model_fields["variant"].annotation),
    "flash_banner": get_args(FlashBannerSection.model_fields["variant"].annotation),
}
FAQ_VARIANTS: Final[tuple[str, ...]] = SECTION_VARIANTS["faq"]
DEFAULT_FAQ_VARIANT: Final = "accordion"

PARIS: Final = ZoneInfo("Europe/Paris")


def paris_today(now: datetime | None = None) -> date:
    """Date calendaire du jour à Paris (``now`` : instant injectable pour les tests, UTC si sans fuseau)."""
    moment = now or datetime.now(UTC)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(PARIS).date()


def check_new_banner_dates(ends_on: str, today: date | None = None) -> None:
    """Règles de date d'un NOUVEAU bandeau (chemins d'écriture seulement, jamais dans le schéma) :
    il ne peut pas être déjà expiré ni durer plus de 60 jours à partir d'aujourd'hui (heure de Paris).
    Lève ``ValueError`` (message en français)."""
    today = today or paris_today()
    end = date.fromisoformat(ends_on)
    if end < today:
        raise ValueError(f"la date de fin du bandeau ({ends_on}) est déjà passée")
    if end > today + timedelta(days=MAX_BANNER_DAYS):
        raise ValueError(f"le bandeau ne peut pas se terminer à plus de {MAX_BANNER_DAYS} jours d'aujourd'hui")


def ensure_faq_section(config: dict[str, Any], variant: str = DEFAULT_FAQ_VARIANT) -> bool:
    """Ajoute la section faq juste avant practical_info si le site est en v2, a assez de questions et pas de section.
    Modifie ``config`` en place ; renvoie vrai si elle a été ajoutée."""
    sections = config.get("sections")
    if not sections or len(config.get("faq") or []) < MIN_FAQ_ITEMS or any(s["type"] == "faq" for s in sections):
        return False
    at = next((i for i, s in enumerate(sections) if s["type"] == "practical_info"), len(sections))
    sections.insert(at, {"type": "faq", "variant": variant})
    return True

def ensure_testimonials_section(config: dict[str, Any], seed: str) -> bool:
    """Ajoute la section testimonials si le site est en v2, a au moins un avis affiché et pas de section : après le
    bandeau d'accueil au-delà de ``REVIEWS_BEFORE_CATALOG`` avis Google (même règle que ``choose_sections``), sinon
    juste avant les infos pratiques (et la FAQ). Modifie ``config`` en place ; renvoie vrai si elle a été ajoutée.
    Ne fait rien si le maximum de sections est atteint (le site reste valide, sans la section)."""
    sections = config.get("sections")
    proof = config.get("socialProof") or {}
    if not sections or not proof.get("featuredReviews") or any(s["type"] == "testimonials" for s in sections):
        return False
    if len(sections) >= MAX_SECTIONS:
        return False
    if int(proof.get("reviewCount") or 0) > REVIEWS_BEFORE_CATALOG:
        at = next((i + 1 for i, s in enumerate(sections) if s["type"] == "hero"), len(sections))
    else:
        at = next((i for i, s in enumerate(sections) if s["type"] in ("faq", "practical_info")), len(sections))
    sections.insert(at, {"type": "testimonials", "variant": pick(seed, "testimonials", TESTIMONIAL_VARIANTS)})
    return True


QUOTE_VARIANT: Final = "standard"


def set_quote_section(config: dict[str, Any], enabled: bool) -> bool:
    """Insère (``enabled``) la section quote_request juste après le catalogue, ou la retire. En place, site v2 requis
    (sans ``sections`` : rien n'est fait). Renvoie vrai s'il y a eu un changement.
    Lève ``ValueError`` si l'insertion dépasse ``MAX_SECTIONS`` ou si le catalogue est absent."""
    sections = config.get("sections")
    if not sections:
        return False
    present = [i for i, s in enumerate(sections) if s["type"] == "quote_request"]
    if not enabled:
        for i in reversed(present):
            del sections[i]
        return bool(present)
    if present:
        return False
    if len(sections) >= MAX_SECTIONS:
        raise ValueError(f"la page contient déjà {MAX_SECTIONS} sections (maximum) : retirez-en une d'abord")
    at = next((i for i, s in enumerate(sections) if s["type"] == "catalog"), None)
    if at is None:
        raise ValueError("la mise en page n'a pas de catalogue : le formulaire de devis se place après lui")
    sections.insert(at + 1, {"type": "quote_request", "variant": QUOTE_VARIANT})
    return True


# -----------------------------------------------------------------------------
# Archétype selon le métier
# -----------------------------------------------------------------------------

_NICHE_KEYWORDS: Final[tuple[tuple[Archetype, frozenset[str]], ...]] = (
    ("artisanal-warm", frozenset({
        "boulangerie", "boulanger", "patisserie", "patissier", "fleuriste", "epicerie", "fromagerie",
        "chocolatier", "chocolaterie", "traiteur",
    })),
    ("editorial-chic", frozenset({
        "coiffeur", "coiffeuse", "coiffure", "barbier", "institut", "beaute", "estheticienne", "esthetique",
        "onglerie", "spa",
    })),
    ("clinical-calm", frozenset({
        "osteopathe", "kine", "kinesitherapeute", "dentiste", "medecin", "infirmier", "infirmiere", "podologue",
        "sophrologue", "psychologue", "orthophoniste",
    })),
    ("bold-craft", frozenset({
        "plombier", "electricien", "menuisier", "macon", "peintre", "couvreur", "serrurier", "chauffagiste",
        "garage", "carrossier",
    })),
    ("modern-bistro", frozenset({
        "restaurant", "bistro", "bistrot", "brasserie", "bar", "cafe", "pizzeria", "creperie",
    })),
)
# « artisan » est trop générique (« artisan boulanger » est une boulangerie) : testé en dernier recours.
_GENERIC_KEYWORDS: Final[tuple[tuple[Archetype, frozenset[str]], ...]] = (("bold-craft", frozenset({"artisan"})),)


def normalize(text: str) -> str:
    """Minuscules, sans accents."""
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def _words(niche: str) -> list[str]:
    return [w for w in re.split(r"[^a-z0-9]+", normalize(niche)) if w]


def _word_matches(word: str, keyword: str) -> bool:
    return word in (keyword, f"{keyword}s", f"{keyword}x")


def archetype_for_niche(niche: str) -> Archetype:
    """Archétype d'un métier (mots-clés normalisés) ; ``artisanal-warm`` par défaut."""
    words = _words(niche)
    for table in (_NICHE_KEYWORDS, _GENERIC_KEYWORDS):
        for word in words:
            for archetype, keywords in table:
                if any(_word_matches(word, keyword) for keyword in keywords):
                    return archetype
    return DEFAULT_ARCHETYPE


# Deuxième style possible par métier (décision du 09/12/2026), tiré une fois pour toutes par commerce : deux commerces
# du même métier ne se ressemblent plus. Santé et bâtiment gardent un style unique (sobriété, devis).
ARCHETYPE_ALTERNATIVES: Final[dict[Archetype, tuple[Archetype, ...]]] = {
    "editorial-chic": ("editorial-chic", "modern-bistro"),
    "artisanal-warm": ("artisanal-warm", "editorial-chic"),
    "modern-bistro": ("modern-bistro", "artisanal-warm"),
    "clinical-calm": ("clinical-calm",),
    "bold-craft": ("bold-craft",),
}
# Un barbier est toujours sur fond sombre.
_DARK_ONLY_KEYWORDS: Final[frozenset[str]] = frozenset({"barbier", "barber", "barbershop"})


def choose_archetype(niche: str, seed: str) -> Archetype:
    """Style d'un commerce : celui du métier, ou son alternative, tiré de façon stable à partir de ``seed``."""
    base = archetype_for_niche(niche)
    if any(_word_matches(word, keyword) for word in _words(niche) for keyword in _DARK_ONLY_KEYWORDS):
        return "modern-bistro"
    return pick(seed, "archetype", ARCHETYPE_ALTERNATIVES[base])  # type: ignore[return-value]


# Compositions de page conçues pour la coiffure et la beauté (le barbier garde son style sombre).
_HAIR_KEYWORDS: Final[frozenset[str]] = frozenset({"coiffeur", "coiffeuse", "coiffure"})
_BEAUTY_KEYWORDS: Final[frozenset[str]] = frozenset(
    {"institut", "beaute", "estheticienne", "esthetique", "onglerie", "spa"}
)
COMPOSITION_ALTERNATIVES: Final[tuple[Composition, ...]] = ("salon-nuancier", "salon-quartier")
# Boulangerie et pâtisserie (décision du 10/12/2026) ; épicerie, fromagerie, fleuriste : rendu par sections.
_BAKERY_KEYWORDS: Final[frozenset[str]] = frozenset({"boulangerie", "boulanger", "boulangere", "patisserie", "patissier"})
BAKERY_COMPOSITIONS: Final[tuple[Composition, ...]] = ("boulangerie-ardoise", "boulangerie-mie")
BEAUTY_COMPOSITION: Final[Composition] = "salon-quartier"


def choose_composition(niche: str, seed: str) -> Composition | None:
    """Composition de page d'un commerce (coiffure/beauté, boulangerie/pâtisserie), tirée de façon stable à partir de ``seed`` ; None sinon."""
    words = _words(niche)

    def has(keywords: frozenset[str]) -> bool:
        return any(_word_matches(word, keyword) for word in words for keyword in keywords)

    if has(_DARK_ONLY_KEYWORDS):
        return None
    if has(_HAIR_KEYWORDS):
        return pick(seed, "composition", COMPOSITION_ALTERNATIVES)  # type: ignore[return-value]
    if has(_BEAUTY_KEYWORDS):
        return BEAUTY_COMPOSITION
    if has(_BAKERY_KEYWORDS):
        return pick(seed, "composition", BAKERY_COMPOSITIONS)  # type: ignore[return-value]
    return None


# -----------------------------------------------------------------------------
# Tirage déterministe
# -----------------------------------------------------------------------------


def pick(seed: str, key: str, options: tuple[str, ...]) -> str:
    """Choix reproductible d'une option : sha256(seed + clé) -> index."""
    digest = hashlib.sha256(f"{seed}\x1f{key}".encode()).digest()
    return options[int.from_bytes(digest[:8], "big") % len(options)]


# -----------------------------------------------------------------------------
# Lecture des données du site
# -----------------------------------------------------------------------------


def has_real_hero_image(hero_image_url: str) -> bool:
    """Vrai si l'image du hero est une vraie photo (pas l'image d'illustration de secours du Copywriter)."""
    return urlsplit(hero_image_url).hostname != FALLBACK_HERO_HOST


def _as_model(config: SiteConfig | dict[str, Any]) -> SiteConfig:
    if isinstance(config, SiteConfig):
        return config
    data = {k: v for k, v in config.items() if k != "sections"}  # les sections sont à (re)calculer
    return SiteConfig.model_validate(data)


# Archétypes des métiers qui travaillent sur devis (plombier, électricien, menuisier…).
QUOTE_ARCHETYPES: Final[frozenset[Archetype]] = frozenset({"bold-craft"})


def catalog_variant(config: SiteConfig) -> str:
    """Variante du catalogue d'après les données : assez de photos -> cartes (prix facultatifs) ; sinon sans prix ->
    piliers ; sinon liste de prix."""
    items = config.services_or_menu
    if sum(1 for item in items if item.image is not None) >= MIN_PHOTO_CARDS:
        return "photo-cards"
    if not any(item.price for item in items):
        return "service-pillars"
    return "price-list"


# Galerie juste après la couverture, pour un commerce riche en photos (tirage stable par commerce).
GALLERY_FIRST_MIN_PHOTOS = 6


def choose_sections(config: SiteConfig | dict[str, Any], archetype: Archetype, seed: str) -> list[Section]:
    """Sections ordonnées pour ce site. Le résultat passe toujours ``SiteConfig`` (règles de schemas.site_config).

    ``archetype`` décide seulement du formulaire de devis : réservé aux métiers de chantier (``bold-craft``), qui
    travaillent sur devis. Un coiffeur ou une boulangerie sans prix connus n'en a pas : ses tarifs sont juste absents.
    """
    cfg = _as_model(config)
    has_reviews = bool(cfg.social_proof.featured_reviews)
    reviews_first = has_reviews and cfg.social_proof.review_count > REVIEWS_BEFORE_CATALOG

    # Une vraie photo est toujours en couverture (essai du 09/12/2026 : la couverture typographique pour les photos
    # notées 3/5 laissait des sites sans aucune photo, les photos Google étant presque toutes à 3).
    hero_variant = (
        pick(seed, "hero", IMAGE_HERO_VARIANTS) if has_real_hero_image(cfg.hero.hero_image) else "compact-typographic"
    )
    testimonials = TestimonialsSection(variant=pick(seed, "testimonials", TESTIMONIAL_VARIANTS))  # type: ignore[arg-type]

    sections: list[Section] = [
        HeaderSection(variant=pick(seed, "header", HEADER_VARIANTS)),  # type: ignore[arg-type]
        HeroSection(variant=hero_variant),  # type: ignore[arg-type]
    ]
    gallery = (
        GallerySection(variant=pick(seed, "gallery", GALLERY_AUTO_VARIANTS))  # type: ignore[arg-type]
        if len(cfg.gallery) >= MIN_GALLERY_PHOTOS else None
    )
    gallery_first = (
        gallery is not None and len(cfg.gallery) >= GALLERY_FIRST_MIN_PHOTOS
        and pick(seed, "gallery_position", ("after-catalog", "after-hero")) == "after-hero"
    )
    if gallery is not None and gallery_first:
        sections.append(gallery)
    if reviews_first:
        sections.append(testimonials)
    catalog = CatalogSection(variant=catalog_variant(cfg))  # type: ignore[arg-type]
    sections.append(catalog)
    no_prices = not any(item.price for item in cfg.services_or_menu)
    if no_prices and archetype in QUOTE_ARCHETYPES and len(sections) + 3 <= MAX_SECTIONS:
        # Artisans sans tarifs fixes : demande de devis juste après le catalogue (CLAUDE.md §7).
        sections.append(QuoteRequestSection(variant=QUOTE_VARIANT))
    if gallery is not None and not gallery_first:
        sections.append(gallery)
    if has_reviews and not reviews_first:
        sections.append(testimonials)
    sections.append(PracticalInfoSection(variant="standard"))
    return sections


# -----------------------------------------------------------------------------
# Réconciliation après un changement de contenu
# -----------------------------------------------------------------------------


def _banner_expired(banner: Any, today: date) -> bool:
    try:
        return date.fromisoformat(str(banner["endsOn"])) < today
    except (KeyError, TypeError, ValueError):
        return True  # illisible : jamais affiché


def reconcile_sections(config: dict[str, Any], today: date | None = None) -> tuple[dict[str, Any], list[str]]:
    """Retire ou ajuste les sections devenues invalides après un changement de contenu.

    ``config`` : dict camelCase (non modifié). Renvoie ``(nouveau dict, messages en français)``.
    Sans ``sections`` (site v1) : rien à faire. ``today`` : date de Paris (injectable pour les tests).
    """
    result = copy.deepcopy(config)
    sections = result.get("sections")
    if not sections:
        return result, []
    messages: list[str] = []
    photos = len(result.get("gallery") or [])
    reviews = (result.get("socialProof") or {}).get("featuredReviews") or []
    services = result.get("servicesOrMenu") or []
    kept: list[dict[str, Any]] = []
    today = today or paris_today()
    banner = result.get("flashBanner")
    banner_expired = banner is not None and _banner_expired(banner, today)
    if banner_expired:
        result["flashBanner"] = banner = None
        messages.append("Bandeau d'information retiré : sa date de fin est passée.")
    for section in sections:
        kind, variant = section.get("type"), section.get("variant")
        if kind == "flash_banner":
            if banner is None:
                if not banner_expired:
                    messages.append("Bandeau d'information retiré de la mise en page : il n'y a plus de contenu.")
                continue
        elif kind == "faq":
            if len(result.get("faq") or []) < MIN_FAQ_ITEMS:
                messages.append(f"FAQ retirée de la mise en page : moins de {MIN_FAQ_ITEMS} questions.")
                continue
        elif kind == "gallery":
            if photos < MIN_GALLERY_PHOTOS:
                messages.append(f"Galerie retirée de la mise en page : moins de {MIN_GALLERY_PHOTOS} photos.")
                continue
            if variant == "before-after" and photos < MIN_BEFORE_AFTER_PHOTOS:
                section = {**section, "variant": "masonry-grid"}
                messages.append(
                    f"Galerie « avant / après » remplacée par une grille : moins de {MIN_BEFORE_AFTER_PHOTOS} photos."
                )
        elif kind == "hero":
            image = (result.get("hero") or {}).get("heroImage") or ""
            if variant in IMAGE_HERO_VARIANTS and not has_real_hero_image(image):
                section = {**section, "variant": "compact-typographic"}
                messages.append("Bandeau d'accueil passé en version typographique : la photo principale est une illustration.")
        elif kind == "testimonials" and not reviews:
            messages.append("Témoignages retirés de la mise en page : plus aucun avis affiché.")
            continue
        elif kind == "catalog" and variant == "photo-cards":
            with_image = sum(1 for item in services if item.get("image"))
            if with_image < MIN_PHOTO_CARDS:
                fallback = "price-list" if any(item.get("price") for item in services) else "service-pillars"
                section = {**section, "variant": fallback}
                label = "liste de prix" if fallback == "price-list" else "piliers de services"
                messages.append(
                    f"Catalogue en cartes photo remplacé par {label} : moins de {MIN_PHOTO_CARDS} éléments avec photo."
                )
        kept.append(section)
    result["sections"] = kept
    return result, messages


__all__ = [
    "DEFAULT_ARCHETYPE",
    "DEFAULT_FAQ_VARIANT",
    "FAQ_VARIANTS",
    "SECTION_VARIANTS",
    "archetype_for_niche",
    "choose_archetype",
    "check_new_banner_dates",
    "ensure_faq_section",
    "paris_today",
    "catalog_variant",
    "choose_sections",
    "has_real_hero_image",
    "normalize",
    "pick",
    "reconcile_sections",
    "set_quote_section",
]
