"""Modules activables par commerce (``module_config``), réglés depuis le QG.

Principe : AUCUNE donnée en double. L'état de chaque module est DÉDUIT des champs actuels de ``site_config`` ; régler
un module écrit ces mêmes champs (via les chemins d'écriture existants : validation ``SiteConfig``, verrou, version,
revalidation, dans ``agents.concierge``). Un module éteint garde ses réglages (ex. ``faq`` reste stocké, seule la
section est retirée), sauf le bandeau d'information dont l'extinction retire aussi le contenu (comportement actuel).

Sites v1 (sans ``sections``) : les modules qui sont des SECTIONS (bandeau, FAQ, devis, galerie, avis) sont
``unavailable`` avec le message « passer en mise en page v2 ». Le rendu v1 est fixe : ni activer ni couper n'a de
sens, et dériver un état « actif » depuis la mise en page par défaut serait trompeur (rien n'est réglable). Le
bouton de réservation ne dépend pas des sections : il reste réglable en v1.

Fonctions pures : ni réseau, ni base. ``apply`` ne modifie jamais son entrée.
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final, Literal, TypeVar
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator
from pydantic.alias_generators import to_camel

from core.layout import (
    REVIEWS_BEFORE_CATALOG,
    SECTION_VARIANTS,
    check_new_banner_dates,
    ensure_faq_section,
    PARIS,
    paris_today,
    set_quote_section,
)
from schemas.raw_business import RawBusiness
from schemas.site_config import (
    MAX_FAQ_ITEMS,
    MAX_SECTIONS,
    MIN_BEFORE_AFTER_PHOTOS,
    MIN_FAQ_ITEMS,
    MIN_GALLERY_PHOTOS,
    CtaLink,
    FaqItem,
    FlashBanner,
    GoogleReviewUrl,
    QuoteRequestConfig,
    ReviewsIntro,
    ReviewsPage,
    ReviewsTitle,
    build_google_review_url,
    parse_iso_date,
)

ModuleKey = Literal[
    "flash_banner", "faq", "quote_request", "booking_button", "gallery", "testimonials",
    "reviews_page", "missed_call_net", "sub_pages",
]
ModuleStatus = Literal["active", "off", "expired", "hidden_by_plan", "fallback", "unavailable", "coming_soon", "scheduled"]

V1_MESSAGE: Final = (
    "Ce site utilise encore l'ancienne mise en page (v1) : ce module n'est pas réglable. "
    "Passez-le d'abord en mise en page v2 depuis le QG."
)
BOOKING_ON_TEXT: Final = "Réserver"
BOOKING_OFF_TEXT: Final = "Appeler"  # texte d'appel du bouton quand il n'y a pas de réservation en ligne
DEFAULT_VARIANTS: Final[dict[str, str]] = {"gallery": "masonry-grid", "testimonials": "cards-grid"}
REQUIRES_V2: Final = "Mise en page v2"
REQUIRES_PLAN: Final = "Essai en cours, ou client en formule Premium"


class ModuleError(ValueError):
    """Erreur métier lisible (français). ``status_code`` : 409 = état incompatible, 422 = saisie invalide."""

    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


class ModuleView(BaseModel):
    """État d'un module, tel que renvoyé au QG. ``params`` : réglages actuels (camelCase), forme propre au module."""

    model_config = ConfigDict(strict=True, extra="forbid")

    key: ModuleKey
    label: str
    enabled: bool
    status: ModuleStatus
    message: str
    params: dict[str, Any]
    requires: list[str]
    settable: bool  # faux : module annoncé, pas encore livré (toute écriture est refusée)


class ModuleChange(BaseModel):
    """Corps de ``PUT /businesses/{slug}/modules/{key}`` : ``params`` propres au module (voir ses ``*Params``)."""

    model_config = ConfigDict(strict=True, extra="forbid")

    enabled: bool
    params: dict[str, Any] | None = None


class _Params(BaseModel):
    model_config = ConfigDict(
        strict=True, extra="forbid", alias_generator=to_camel, validate_by_alias=True, validate_by_name=True,
        serialize_by_alias=True, str_strip_whitespace=True,
    )


_CTA_ADAPTER: Final = TypeAdapter(CtaLink)


class FaqParams(_Params):
    items: list[FaqItem] = Field(max_length=MAX_FAQ_ITEMS)


class QuoteParams(QuoteRequestConfig):
    """Prestations proposées dans le formulaire de devis (mêmes règles que ``quoteRequest.services``)."""


class BookingParams(_Params):
    url: str | None = None  # lien fourni par le fondateur ; sinon le lien connu des données du commerce

    @field_validator("url")
    @classmethod
    def _https_only(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            checked = _CTA_ADAPTER.validate_python(value)
        except ValidationError as exc:
            raise ValueError("le lien de réservation doit être une URL https:// valide") from exc
        if not checked.startswith("https://"):
            raise ValueError("le lien de réservation doit commencer par https://")
        return checked


class ReviewsParams(_Params):
    """Réglages de la page /avis (écriture). Absent : valeur actuelle conservée, sinon défaut (titre) ou lien connu.
    ``intro`` envoyé à ``null`` : l'introduction est retirée. Aucun champ de tri par satisfaction (règle Google)."""

    title: ReviewsTitle | None = None
    intro: ReviewsIntro | None = None
    google_review_url: GoogleReviewUrl | None = None


class VariantParams(_Params):
    variant: str | None = None


def _fmt_errors(exc: ValidationError) -> str:
    parts: list[str] = []
    for err in exc.errors()[:5]:
        where = ".".join(str(p) for p in err["loc"])
        message = str(err["msg"]).removeprefix("Value error, ")
        parts.append(f"{where} : {message}" if where else message)
    return " ; ".join(parts)


_M = TypeVar("_M", bound=BaseModel)  # syntaxe TypeVar : compatible Python 3.11 (pas de def f[T] avant 3.12)


def _parse(model: type[_M], params: dict[str, Any] | None, what: str) -> _M | None:
    if params is None:
        return None
    try:
        return model.model_validate(params)
    except ValidationError as exc:
        raise ModuleError(f"Réglages « {what} » invalides : {_fmt_errors(exc)}") from exc


# -----------------------------------------------------------------------------
# Lecture du site (dict camelCase)
# -----------------------------------------------------------------------------


def _is_v2(cfg: dict[str, Any]) -> bool:
    return bool(cfg.get("sections"))


def _has_section(cfg: dict[str, Any], kind: str) -> bool:
    return any(s.get("type") == kind for s in cfg.get("sections") or [])


def _section(cfg: dict[str, Any], kind: str) -> dict[str, Any] | None:
    return next((s for s in cfg.get("sections") or [] if s.get("type") == kind), None)


def _require_v2(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    sections: list[dict[str, Any]] | None = cfg.get("sections")
    if not sections:
        raise ModuleError(V1_MESSAGE, 409)
    return sections


def _raw(business: dict[str, Any]) -> RawBusiness | None:
    data = business.get("raw_data")
    if not data:
        return None
    try:
        return RawBusiness.model_validate(data)
    except ValidationError:
        return None


def known_booking_url(business: dict[str, Any]) -> str | None:
    """Lien de réservation partenaire connu : celui du Hunter, sinon le 1er trouvé sur l'ancien site."""
    raw = _raw(business)
    if raw is None:
        return None
    return raw.external_booking_url or (raw.material.booking_url if raw.material is not None else None)


def phone_link(cfg: dict[str, Any], business: dict[str, Any]) -> str | None:
    """Lien ``tel:`` du commerce (téléphone des données brutes, sinon contact légal du site), ou None."""
    raw = _raw(business)
    candidates = [raw.phone if raw else None, (cfg.get("legal") or {}).get("contact")]
    for candidate in candidates:
        if candidate:
            try:
                return _CTA_ADAPTER.validate_python(f"tel:{candidate}")
            except ValidationError:
                continue
    return None


def quote_state(status: str, plan: str | None) -> Literal["active", "preview", "hidden"]:
    """Même règle que ``site-template/src/lib/site.ts`` (``quoteStateFor``) et la RPC ``submit_quote_request`` :
    envoi seulement en essai ou client Premium ; aperçu désactivé sur une démo ; masqué chez un client Essentiel."""
    if status == "TRIAL":
        return "active"
    if status in ("ACTIVE", "PAST_DUE"):
        return "active" if plan == "PREMIUM" else "hidden"
    return "preview"


HIBERNATION_DAY: Final = 8


def is_hibernating(business: dict[str, Any], today: date) -> bool:
    """Essai en veille : TRIAL depuis J+8 (minuit de Paris), comme ``site-template/src/lib/hibernation.ts``.
    Début de l'essai = ``status_changed_at`` ; absent ou illisible : jamais de veille."""
    if business.get("status") != "TRIAL" or not business.get("status_changed_at"):
        return False
    try:
        started = datetime.fromisoformat(str(business["status_changed_at"]).replace("Z", "+00:00"))
    except ValueError:
        return False
    if started.tzinfo is None:
        started = started.replace(tzinfo=UTC)
    return today >= started.astimezone(PARIS).date() + timedelta(days=HIBERNATION_DAY)


def _is_booking_link(link: str) -> bool:
    """Vrai pour un lien https de réservation ; l'itinéraire Google Maps de repli du Copywriter n'en est pas un."""
    if not link.startswith("https://"):
        return False
    parts = urlsplit(link)
    return not ((parts.hostname or "") in ("www.google.com", "google.com") and parts.path.startswith("/maps"))


def _insert(sections: list[dict[str, Any]], section: dict[str, str], at: int, label: str) -> None:
    if len(sections) >= MAX_SECTIONS:
        raise ModuleError(
            f"La page contient déjà {MAX_SECTIONS} sections (maximum) : retirez-en une avant d'ajouter « {label} ».", 409
        )
    sections.insert(at, section)


def _remove(cfg: dict[str, Any], kind: str) -> None:
    cfg["sections"] = [s for s in cfg.get("sections") or [] if s.get("type") != kind]


def _view(key: ModuleKey, label: str, enabled: bool, status: ModuleStatus, message: str, params: dict[str, Any],
          requires: list[str], settable: bool = True) -> ModuleView:
    return ModuleView(key=key, label=label, enabled=enabled, status=status, message=message, params=params,
                      requires=requires, settable=settable)


def _v1_view(key: ModuleKey, label: str, params: dict[str, Any], requires: list[str]) -> ModuleView:
    return _view(key, label, False, "unavailable", V1_MESSAGE, params, requires)


def _fr_date(iso: str) -> str:
    d = parse_iso_date(iso)
    return d.strftime("%d/%m/%Y")


# -----------------------------------------------------------------------------
# flash_banner
# -----------------------------------------------------------------------------

_BANNER_FIELDS: Final = ("text", "kind", "startsOn", "endsOn")


def _banner_params(cfg: dict[str, Any]) -> dict[str, Any]:
    banner = cfg.get("flashBanner") or {}
    return {k: banner.get(k) for k in _BANNER_FIELDS}


def _describe_flash(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, params, requires = "Bandeau d'information", _banner_params(cfg), [REQUIRES_V2]
    if not _is_v2(cfg):
        return _v1_view("flash_banner", label, params, requires)
    banner = cfg.get("flashBanner")
    on = _has_section(cfg, "flash_banner")
    if banner is not None:
        try:
            expired = parse_iso_date(str(banner["endsOn"])) < today
        except (KeyError, ValueError):
            expired = True
        if expired:
            return _view("flash_banner", label, False, "expired",
                         f"Le bandeau a expiré le {_fr_date(banner['endsOn'])} : il n'est plus affiché.", params, requires)
    if on and banner is not None:
        starts = banner.get("startsOn")
        if starts and parse_iso_date(str(starts)) > today:
            return _view("flash_banner", label, True, "scheduled",
                         f"Programmé du {_fr_date(starts)} au {_fr_date(banner['endsOn'])} : pas encore affiché.",
                         params, requires)
        return _view("flash_banner", label, True, "active", f"Affiché jusqu'au {_fr_date(banner['endsOn'])} (inclus).",
                     params, requires)
    return _view("flash_banner", label, False, "off", "Aucun bandeau affiché (actu, urgence ou congés).", params, requires)


def _apply_flash(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    sections = _require_v2(new)
    if not change.enabled:
        new["flashBanner"] = None
        _remove(new, "flash_banner")
        return new
    given = _parse(FlashBanner, change.params, "bandeau")
    banner = given.model_dump(mode="json", by_alias=True) if given else new.get("flashBanner")
    if banner is None:
        raise ModuleError("Indiquez le texte, le type et la date de fin du bandeau pour l'afficher.")
    try:
        check_new_banner_dates(banner["endsOn"])
    except (ValueError, KeyError) as exc:
        raise ModuleError(f"Bandeau invalide : {exc}") from exc
    new["flashBanner"] = banner
    sections[:] = [s for s in sections if s.get("type") != "flash_banner"]
    sections.insert(0, {"type": "flash_banner", "variant": "strip"})
    return new


# -----------------------------------------------------------------------------
# faq
# -----------------------------------------------------------------------------


def _describe_faq(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, items = "Questions fréquentes (FAQ)", cfg.get("faq") or []
    params, requires = {"items": items}, [REQUIRES_V2, f"Au moins {MIN_FAQ_ITEMS} questions"]
    if not _is_v2(cfg):
        return _v1_view("faq", label, params, requires)
    if _has_section(cfg, "faq"):
        return _view("faq", label, True, "active", f"{len(items)} question(s) affichée(s).", params, requires)
    if len(items) < MIN_FAQ_ITEMS:
        return _view("faq", label, False, "off",
                     f"FAQ coupée : {len(items)} question(s) enregistrée(s), il en faut au moins {MIN_FAQ_ITEMS} "
                     "pour l'afficher.", params, requires)
    return _view("faq", label, False, "off", f"FAQ coupée : {len(items)} question(s) conservée(s).", params, requires)


def _apply_faq(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    _require_v2(new)
    given = _parse(FaqParams, change.params, "FAQ")
    if given is not None:
        new["faq"] = [i.model_dump(mode="json") for i in given.items]  # réglages conservés, même coupée
    if not change.enabled:
        _remove(new, "faq")
        return new
    count = len(new.get("faq") or [])
    if count < MIN_FAQ_ITEMS:
        raise ModuleError(f"La FAQ a besoin d'au moins {MIN_FAQ_ITEMS} questions pour être affichée ({count} actuellement).")
    if not _has_section(new, "faq") and len(new["sections"]) >= MAX_SECTIONS:
        raise ModuleError(f"La page contient déjà {MAX_SECTIONS} sections (maximum) : retirez-en une d'abord.", 409)
    ensure_faq_section(new)
    return new


# -----------------------------------------------------------------------------
# quote_request
# -----------------------------------------------------------------------------


def _describe_quote(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, requires = "Demande de devis", [REQUIRES_V2, REQUIRES_PLAN]
    services = (cfg.get("quoteRequest") or {}).get("services") or []
    params = {"services": services}
    if not _is_v2(cfg):
        return _v1_view("quote_request", label, params, requires)
    if not _has_section(cfg, "quote_request"):
        return _view("quote_request", label, False, "off", "Formulaire de devis coupé.", params, requires)
    state = quote_state(str(business.get("status")), business.get("plan"))
    if is_hibernating(business, today):
        return _view("quote_request", label, True, "hidden_by_plan",
                     "Essai en veille : site en pause, formulaire masqué.", params, requires)
    if state == "hidden":
        return _view("quote_request", label, True, "hidden_by_plan",
                     "Activé mais masqué sur le site : le formulaire n'est visible que pendant l'essai ou en formule "
                     "Premium.", params, requires)
    suffix = " Aperçu désactivé tant que le commerce n'est pas en essai." if state == "preview" else ""
    if not services:
        return _view("quote_request", label, True, "fallback",
                     "Formulaire actif sans liste de prestations : les visiteurs décrivent leur besoin dans un champ "
                     "libre." + suffix, params, requires)
    return _view("quote_request", label, True, "active", f"Formulaire actif ({len(services)} prestation(s))." + suffix,
                 params, requires)


def _apply_quote(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    _require_v2(new)
    given = _parse(QuoteParams, change.params, "devis")
    try:
        set_quote_section(new, change.enabled)
    except ValueError as exc:
        raise ModuleError(str(exc), 409) from exc
    if given is not None:
        new["quoteRequest"] = {"services": list(given.services)}  # sinon : réglages existants conservés
    return new


# -----------------------------------------------------------------------------
# booking_button
# -----------------------------------------------------------------------------


def _describe_booking(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, requires = "Bouton de réservation", []
    link = str((cfg.get("hero") or {}).get("ctaLink") or "")
    known = known_booking_url(business)
    on = _is_booking_link(link)
    params = {"url": link if on else None, "knownUrl": known}
    if on:
        return _view("booking_button", label, True, "active", "Le bouton d'action du haut de page mène à la réservation "
                     "en ligne.", params, requires)
    if known is None:
        return _view("booking_button", label, False, "unavailable",
                     "Aucun lien de réservation connu : le bouton reste « Appeler ». Le fondateur peut en indiquer un.",
                     params, requires)
    return _view("booking_button", label, False, "off",
                 "Le bouton d'action du haut de page appelle le commerce ; un lien de réservation est connu.", params,
                 requires)


def _apply_booking(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    hero = new["hero"]
    if change.enabled:
        given = _parse(BookingParams, change.params, "réservation")
        url = (given.url if given else None) or known_booking_url(business)
        if url is None:
            raise ModuleError("Aucun lien de réservation connu : indiquez-en un (https://…) pour activer le bouton.")
        hero["ctaLink"], hero["ctaText"] = url, BOOKING_ON_TEXT
        return new
    if not _is_booking_link(str(hero.get("ctaLink") or "")):
        return new  # déjà sur l'appel (ou un autre repli) : rien à changer
    link = phone_link(new, business)
    if link is None:
        raise ModuleError("Aucun numéro de téléphone connu : impossible de revenir au bouton « Appeler ».", 409)
    hero["ctaLink"] = link
    text = str(hero.get("ctaText") or "")
    if not text or any(word in text.casefold() for word in ("réserv", "reserv", "rendez-vous", "rdv")):
        hero["ctaText"] = BOOKING_OFF_TEXT  # texte de réservation : inadapté à un appel ; sinon texte conservé
    return new


# -----------------------------------------------------------------------------
# gallery / testimonials
# -----------------------------------------------------------------------------


def _variant_of(cfg: dict[str, Any], kind: str) -> str | None:
    section = _section(cfg, kind)
    return section.get("variant") if section else None


def _check_variant(kind: str, variant: str) -> None:
    allowed = SECTION_VARIANTS[kind]
    if variant not in allowed:
        raise ModuleError(f"Variante « {variant} » inconnue (possibles : {', '.join(allowed)}).")


def _describe_gallery(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, requires = "Galerie photos", [REQUIRES_V2, f"Au moins {MIN_GALLERY_PHOTOS} photos"]
    photos = len(cfg.get("gallery") or [])
    params = {"variant": _variant_of(cfg, "gallery"), "photoCount": photos,
              "variants": list(SECTION_VARIANTS["gallery"])}
    if not _is_v2(cfg):
        return _v1_view("gallery", label, params, requires)
    if _has_section(cfg, "gallery"):
        return _view("gallery", label, True, "active", f"Galerie affichée ({photos} photos).", params, requires)
    if photos < MIN_GALLERY_PHOTOS:
        return _view("gallery", label, False, "unavailable",
                     f"{photos} photo(s) : il en faut au moins {MIN_GALLERY_PHOTOS} pour afficher une galerie.", params,
                     requires)
    return _view("gallery", label, False, "off", f"Galerie coupée ({photos} photos conservées).", params, requires)


def _apply_gallery(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    sections = _require_v2(new)
    if not change.enabled:
        _remove(new, "gallery")
        return new
    given = _parse(VariantParams, change.params, "galerie")
    existing = _section(new, "gallery")
    variant = (given.variant if given and given.variant else None) or (existing or {}).get("variant") \
        or DEFAULT_VARIANTS["gallery"]
    _check_variant("gallery", variant)
    photos = len(new.get("gallery") or [])
    if photos < MIN_GALLERY_PHOTOS:
        raise ModuleError(f"La galerie exige au moins {MIN_GALLERY_PHOTOS} photos ({photos} actuellement).", 409)
    if variant == "before-after" and photos < MIN_BEFORE_AFTER_PHOTOS:
        raise ModuleError(f"La galerie « avant / après » exige au moins {MIN_BEFORE_AFTER_PHOTOS} photos.", 409)
    if existing is not None:
        existing["variant"] = variant
        return new
    after = max((i for i, s in enumerate(sections) if s["type"] in ("catalog", "quote_request")), default=-1)
    _insert(sections, {"type": "gallery", "variant": variant}, after + 1, "Galerie photos")
    return new


def _describe_testimonials(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, requires = "Avis clients", [REQUIRES_V2, "Au moins un avis"]
    reviews = (cfg.get("socialProof") or {}).get("featuredReviews") or []
    params = {"variant": _variant_of(cfg, "testimonials"), "reviewCount": len(reviews),
              "variants": list(SECTION_VARIANTS["testimonials"])}
    if not _is_v2(cfg):
        return _v1_view("testimonials", label, params, requires)
    if _has_section(cfg, "testimonials"):
        return _view("testimonials", label, True, "active", f"{len(reviews)} avis affiché(s).", params, requires)
    if not reviews:
        return _view("testimonials", label, False, "unavailable", "Aucun avis enregistré : rien à afficher.", params,
                     requires)
    return _view("testimonials", label, False, "off", f"Avis coupés ({len(reviews)} conservé(s)).", params, requires)


def _apply_testimonials(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    sections = _require_v2(new)
    if not change.enabled:
        _remove(new, "testimonials")
        return new
    given = _parse(VariantParams, change.params, "avis")
    existing = _section(new, "testimonials")
    variant = (given.variant if given and given.variant else None) or (existing or {}).get("variant") \
        or DEFAULT_VARIANTS["testimonials"]
    _check_variant("testimonials", variant)
    if not (new.get("socialProof") or {}).get("featuredReviews"):
        raise ModuleError("Aucun avis enregistré : rien à afficher.", 409)
    if existing is not None:
        existing["variant"] = variant
        return new
    if int((new.get("socialProof") or {}).get("reviewCount") or 0) > REVIEWS_BEFORE_CATALOG:
        at = next((i for i, s in enumerate(sections) if s["type"] in ("catalog", "practical_info")), len(sections))
        # juste après le hero
    else:
        at = next((i for i, s in enumerate(sections) if s["type"] in ("faq", "practical_info")), len(sections))
    _insert(sections, {"type": "testimonials", "variant": variant}, at, "Avis clients")
    return new


# -----------------------------------------------------------------------------
# reviews_page (page /avis)
# -----------------------------------------------------------------------------

REVIEWS_SLUG: Final = "avis"
REVIEWS_DEFAULT_TITLE: Final = "Votre avis compte"


def known_review_url(business: dict[str, Any]) -> str | None:
    """Lien d'avis Google reconstruit depuis ``raw_data.google_place_id`` (rien n'est stocké en plus)."""
    raw = _raw(business)
    return build_google_review_url(raw.google_place_id if raw else None)


def _reviews_page(cfg: dict[str, Any]) -> dict[str, Any] | None:
    return next((p for p in cfg.get("pages") or [] if p.get("slug") == REVIEWS_SLUG), None)


def _describe_reviews(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
    label, requires = "Page /avis", [REQUIRES_PLAN, "Lien d'avis Google (fiche Google connue ou fourni)"]
    page, known = _reviews_page(cfg), known_review_url(business)
    params = {"title": (page or {}).get("title"), "intro": (page or {}).get("intro"),
              "googleReviewUrl": (page or {}).get("googleReviewUrl"), "knownUrl": known}
    if page is None:
        if known is None:
            return _view("reviews_page", label, False, "unavailable",
                         "Aucun lien d'avis Google connu (fiche Google absente) : indiquez-en un pour activer la page.",
                         params, requires)
        return _view("reviews_page", label, False, "off", "Page /avis coupée.", params, requires)
    if is_hibernating(business, today):
        return _view("reviews_page", label, True, "hidden_by_plan",
                     "Essai en veille : site en pause, page masquée.", params, requires)
    state = quote_state(str(business.get("status")), business.get("plan"))
    if state == "hidden":
        return _view("reviews_page", label, True, "hidden_by_plan",
                     "Activée mais masquée sur le site : la page /avis n'est visible que pendant l'essai ou en formule "
                     "Premium.", params, requires)
    if state == "preview":
        return _view("reviews_page", label, True, "active",
                     "Page /avis visible en aperçu (démo) ; elle restera visible à l'essai et en formule Premium.",
                     params, requires)
    return _view("reviews_page", label, True, "active", "Page /avis publiée.", params, requires)


def _apply_reviews(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
    new = copy.deepcopy(cfg)
    others = [p for p in new.get("pages") or [] if p.get("slug") != REVIEWS_SLUG]
    if not change.enabled:
        # Éteindre = retirer la page : titre et introduction ne sont stockés nulle part ailleurs (perdus).
        if others:
            new["pages"] = others
        else:
            new.pop("pages", None)
        return new
    given = _parse(ReviewsParams, change.params, "page /avis")
    fields = given.model_fields_set if given else set()
    existing = _reviews_page(new) or {}
    url = (given.google_review_url if given else None) or existing.get("googleReviewUrl") or known_review_url(business)
    if url is None:
        raise ModuleError("Aucun lien d'avis Google connu : indiquez-en un (https://search.google.com/local/"
                          "writereview?placeid=… ou https://g.page/r/…) pour activer la page.")
    title = (given.title if given else None) or existing.get("title") or REVIEWS_DEFAULT_TITLE
    intro = given.intro if given is not None and "intro" in fields else existing.get("intro")
    page = ReviewsPage(title=title, intro=intro, google_review_url=url).model_dump(mode="json", by_alias=True)
    new["pages"] = [page, *others]
    return new


# -----------------------------------------------------------------------------
# Modules annoncés, pas encore livrés
# -----------------------------------------------------------------------------


def _coming_soon(key: ModuleKey, label: str, what: str) -> ModuleSpec:
    def describe(cfg: dict[str, Any], business: dict[str, Any], today: date) -> ModuleView:
        return _view(key, label, False, "coming_soon", f"{what} Pas encore disponible.", {}, ["Formule Premium"],
                     settable=False)

    def apply(cfg: dict[str, Any], business: dict[str, Any], change: ModuleChange) -> dict[str, Any]:
        raise ModuleError(f"Le module « {label} » n'est pas encore disponible : il ne peut pas être réglé.", 409)

    return ModuleSpec(key, label, describe, apply, settable=False)


@dataclass(frozen=True, slots=True)
class ModuleSpec:
    key: ModuleKey
    label: str
    describe: Callable[[dict[str, Any], dict[str, Any], date], ModuleView]
    apply: Callable[[dict[str, Any], dict[str, Any], ModuleChange], dict[str, Any]]
    settable: bool = True


MODULES: Final[dict[str, ModuleSpec]] = {
    spec.key: spec
    for spec in (
        ModuleSpec("flash_banner", "Bandeau d'information", _describe_flash, _apply_flash),
        ModuleSpec("faq", "Questions fréquentes (FAQ)", _describe_faq, _apply_faq),
        ModuleSpec("quote_request", "Demande de devis", _describe_quote, _apply_quote),
        ModuleSpec("booking_button", "Bouton de réservation", _describe_booking, _apply_booking),
        ModuleSpec("gallery", "Galerie photos", _describe_gallery, _apply_gallery),
        ModuleSpec("testimonials", "Avis clients", _describe_testimonials, _apply_testimonials),
        ModuleSpec("reviews_page", "Page /avis", _describe_reviews, _apply_reviews),
        _coming_soon("missed_call_net", "Filet anti-appels manqués", "Réponse automatique aux appels manqués."),
        _coming_soon("sub_pages", "Pages supplémentaires", "Pages en plus de l'accueil (multi-pages)."),
    )
}


def describe_modules(cfg: dict[str, Any], business: dict[str, Any], today: date | None = None) -> list[ModuleView]:
    """État de tous les modules (ordre du registre), déduit de ``cfg`` (dict camelCase) et du commerce
    (``status``, ``plan``, ``raw_data``). ``today`` : jour de Paris, injectable."""
    day = today or paris_today()
    return [spec.describe(cfg, business, day) for spec in MODULES.values()]


def describe_module(key: str, cfg: dict[str, Any], business: dict[str, Any], today: date | None = None) -> ModuleView:
    return get_spec(key).describe(cfg, business, today or paris_today())


def get_spec(key: str) -> ModuleSpec:
    spec = MODULES.get(key)
    if spec is None:
        raise ModuleError(f"Module « {key} » inconnu (possibles : {', '.join(MODULES)}).", 404)
    return spec


def apply_module(cfg: dict[str, Any], business: dict[str, Any], key: str, change: ModuleChange) -> dict[str, Any]:
    """Nouveau ``site_config`` (dict camelCase) après réglage du module ``key`` ; ``cfg`` n'est pas modifié.
    Lève ``ModuleError`` (404 module inconnu, 409 état incompatible, 422 saisie invalide). Le résultat doit encore
    passer ``SiteConfig.model_validate`` avant écriture (fait par ``apply_content_edit``)."""
    return get_spec(key).apply(cfg, business, change)


__all__ = [
    "MODULES",
    "ModuleChange",
    "ModuleError",
    "ModuleSpec",
    "ModuleView",
    "apply_module",
    "describe_module",
    "describe_modules",
    "known_booking_url",
    "known_review_url",
    "quote_state",
]
