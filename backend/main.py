"""API du backend Vitro, appelée uniquement par le dashboard (côté serveur).

- Authentification : ``Authorization: Bearer <VITRO_DASHBOARD_API_SECRET>``.
- Les missions (Hunter, Copywriter) s'exécutent en arrière-plan ; leur suivi est
  dans ``agent_jobs`` (QUEUED -> RUNNING -> SUCCEEDED | FAILED).
- Garde-fous budget : une seule mission de chaque type à la fois, et plafond de
  dépenses journalier (VITRO_DAILY_BUDGET_USD) vérifié AVANT chaque lancement.

Lancement : ``uvicorn main:app --port 8000`` (depuis backend/).
"""

from __future__ import annotations

import asyncio
import hmac
import ipaddress
import logging
import re
import time
import unicodedata
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal, Protocol
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Path, Query, Request, status
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from pydantic.alias_generators import to_camel

from agents.concierge import UNSET, ConciergeError, ConciergeService, task_out
from agents.hunter import PLACE_ID_PATTERN
from core.agents import AgentDisabledError
from core.database import MIGRATION_034_JOBS_HINT, is_check_violation_error
from core.chat import THREAD_RE, ChatError, ChatService
from core.domains import DnsLookupError, InvalidDomainError, check_https, inspect_domain, normalize_domain
from core.call_summary import MAX_NOTES_CHARS, MIN_NOTES_CHARS
from core.reviews import MAX_CHOSEN_REVIEWS
from core.custom_hostnames import certificate_view, domains_in_use, saas_client
from integrations.cloudflare_saas import CloudflareError
from core.sandbox import (
    MAX_INSTRUCTIONS_CHARS,
    MAX_REQUEST_CHARS,
    MIN_REQUEST_CHARS,
    SANDBOX_AGENTS,
    SandboxError,
    SandboxService,
    SupabaseSandboxRepository,
)
from core.config import config_issues, get_settings
from core.modules import ModuleChange
from core.site_compare import build_comparison, demo_facts
from integrations import pagespeed
from core.obligations import (
    DoneIn,
    ObligationEvent,
    ObligationSettings,
    ObligationsView,
    SettingsIn,
    check_kind,
    check_period,
    compute,
    due_period_exists,
)
from core.obligations_repo import ObligationsStore
from core.costs import (  # noqa: F401 — réexportés : main.EST_COST_* reste l'adresse historique
    EST_COST_PER_CALL_SUMMARY,
    EST_COST_PER_EDIT,
    EST_COST_PER_MESSAGE,
    EST_COST_PER_PHOTO,
    EST_COST_PER_PLACE,
    EST_COST_PER_SITE,
    EST_COST_PLACE_SEARCH,
    EST_COST_SANDBOX,
)
from core.autopilot import (
    RECENT_RUNS,
    RUN_NOW_COOLDOWN_SECONDS,
    AUTOPILOT_REQUESTER,
    TICK_SECONDS,
    AutopilotError,
    AutopilotSettings,
    AutopilotStore,
    DuplicateTargetError,
    MemoryAutopilotStore,
    TargetLimitError,
    TargetNotFoundError,
    autopilot_loop,
    next_run_at,
    run_autopilot,
)
from core.budget import BudgetSettings, month_key, percent_used, start_of_month_paris
from core.budget_repo import BudgetStore, MemoryBudgetStore
from core.commitments import (
    CANCELLABLE_KINDS,
    LABELS as COMMITMENT_LABELS,
    Commitment,
    CommitmentKind,
    compute_due_at,
    is_overdue,
    modifications_this_month,
)
from core.commitments_repo import CommitmentsStore, MemoryCommitmentsStore
from core.merchant_links import (
    ELIGIBLE_STATUSES as MERCHANT_STATUSES,
    MerchantAuthError,
    MerchantContext,
    MerchantLinkStore,
    is_valid_token_format,
)
from core.site_export import EXPORT_LOCK, ExportSource, SiteExportError, build_site_zip, export_filename
from core.push import PushStore, PushSubscriptionIn, PushUnsubscribeIn
from core.reviews_poster import reviews_qr_svg
from core.jobs import Job, JobKind, JobStore, SupabaseJobStore
from schemas.site_config import (
    MAX_FAQ_ITEMS,
    MAX_FOCAL_POINTS,
    MAX_QUOTE_SERVICES,
    Archetype,
    Composition,
    FaqItem,
    FlashBanner,
    FocalPoint,
    HexColor,
    HttpsUrl,
    Section,
    SiteConfig,
    check_no_control_chars,
)
from scripts import purge_prospects

logger = logging.getLogger("vitro.api")

SANDBOX_COOLDOWN_SECONDS = 10.0  # bac à sable : 1 essai par agent toutes les 10 secondes
SANDBOX_TIMEOUT_SECONDS = 240.0
MAX_SANDBOX_REQUEST_BYTES = 60_000  # 4000 + 2000 caractères, même tout en échappements JSON, + enveloppe
CALL_SUMMARY_COOLDOWN_SECONDS = 10.0  # résumé d'appel : 1 par commerce toutes les 10 secondes
MAX_CALL_SUMMARY_REQUEST_BYTES = 40_000  # 4000 caractères, même tout en échappements JSON, + enveloppe
MAX_PHOTO_REQUEST_BYTES = 11_500_000  # ~8 Mo d'image en base64 + enveloppe JSON
CONFIG_CHECK_TTL_SECONDS = 300  # cache mémoire de /config/check
SLUG_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
AUDIT_COOLDOWN_SECONDS = 600.0  # comparateur : 1 mesure par commerce toutes les 10 minutes
AUDIT_TIMEOUT_SECONDS = 85.0  # comparateur : durée maximale des mesures (le QG attend 100 s)


def is_public_host(host: str) -> bool:
    """Faux pour un domaine d'aperçu local (localhost, *.localhost, 127.0.0.1, *.test, IP privée) : Google ne peut pas le charger."""
    host = host.lower().rstrip(".")
    if not host or host == "localhost" or host.endswith((".localhost", ".test", ".local", ".internal")):
        return False
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return "." in host
    return address.is_global

Runner = Callable[[dict[str, Any]], Awaitable[tuple[dict[str, Any], float]]]
# slug -> score de vendabilité (None : commerce inconnu ou antérieur au Hunter v2).
ScoreLookup = Callable[[str], Awaitable[int | None]]
PlaceSearcher = Callable[[str, str], Awaitable[tuple[list["PlaceCandidateOut"], float]]]

DEFAULT_JOB_LIMIT_S = 300.0
HUNT_JOB_LIMIT_S = 900.0  # = délai accordé au run Apify (integrations/apify_maps.py)
MAX_JOB_LIMIT_S = 1800.0
ADD_BUSINESS_JOB_LIMIT_S = 600.0  # relecture d'une fiche Apify (délai 600 s) + registre + PageSpeed
PLACE_SEARCH_TIMEOUT_S = 90.0  # recherche synchrone de 5 fiches au plus (la requête HTTP du QG attend)
BREAKER_LOOKBACK = 10
BREAKER_THRESHOLD = 3
SERVER_STOP_ERROR = "Mission interrompue (arrêt du serveur)."
SERVER_RESTART_ERROR = "Serveur redémarré pendant la mission."
BREAKER_SUFFIX = (
    " — Agent mis en pause automatiquement après 3 échecs consécutifs : "
    "réactivez-le dans Équipe une fois la cause comprise."
)
AGENT_PAUSED_DETAIL = "Agent en pause : réactivez-le dans Équipe."


def job_time_limit(kind: str, params: dict[str, Any]) -> float:
    """Durée maximale (secondes) d'une mission : 300 s ; chasse : 900 s (délai Apify), + 60 s par lieu avec génération."""
    if kind == "ADD_BUSINESS":
        return ADD_BUSINESS_JOB_LIMIT_S
    if kind != "HUNT":
        return DEFAULT_JOB_LIMIT_S
    max_places = params.get("max_places")
    places = max_places if isinstance(max_places, int) and max_places > 0 else 0
    extra = 60.0 * places if params.get("generate") else 0.0
    return min(HUNT_JOB_LIMIT_S + extra, MAX_JOB_LIMIT_S)


class AgentGate(Protocol):
    """Accès à l'interrupteur ``agents.enabled`` (injectable dans les tests)."""

    async def is_enabled(self, name: str) -> bool: ...
    async def pause(self, name: str) -> None: ...


class SupabaseAgentGate:
    async def is_enabled(self, name: str) -> bool:
        from core.agents import is_agent_enabled
        from core.database import get_supabase

        return await is_agent_enabled(await get_supabase(), name)

    async def pause(self, name: str) -> None:
        from core.agents import pause_agent
        from core.database import get_supabase

        await pause_agent(await get_supabase(), name)


async def lookup_sellability_score(slug: str) -> int | None:
    """Lit ``businesses.sellability_score`` (colonne absente = migration 011 non appliquée = pas de blocage)."""
    from core.database import get_supabase, is_missing_column_error

    db = await get_supabase()
    try:
        rows = (await db.table("businesses").select("sellability_score").eq("slug", slug).limit(1).execute()).data
    except Exception as exc:
        if is_missing_column_error(exc):
            logger.warning("Colonne sellability_score absente (migration 011 non appliquée) : pas de blocage")
            return None
        raise
    return rows[0]["sellability_score"] if rows else None


# -----------------------------------------------------------------------------
# Exécution réelle des agents (remplacée par des faux dans les tests)
# -----------------------------------------------------------------------------


async def run_hunt_job(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    from agents.hunter import run_hunter

    report = await run_hunter(params["niche"], params["city"], params["max_places"], generate=params["generate"])
    payload = report.as_payload()
    return payload, report.apify_cost_usd + report.generation_cost_usd


async def run_add_business_job(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    from agents.hunter import add_business

    report = await add_business(params["place_id"], params["niche"], params["source"], params.get("contact_request_id"))
    return report.as_payload(), report.apify_cost_usd


async def run_place_search(name: str, city: str) -> tuple[list[PlaceCandidateOut], float]:
    """Recherche Apify synchrone (5 fiches au plus) : (candidats, coût réel en USD)."""
    from agents.hunter import search_place_candidates

    places, cost = await search_place_candidates(name, city)
    return [
        PlaceCandidateOut(
            place_id=p.place_id, title=p.title, address=p.address, category=p.category,
            website=p.website if p.website and p.website.lower().startswith(("https://", "http://")) else None,
        )
        for p in places
    ], cost


async def run_outreach_job(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    from agents.outreach import run_outreach

    report = await run_outreach(params["limit"])
    return report.as_payload(), report.cost_usd


async def run_generate_job(params: dict[str, Any]) -> tuple[dict[str, Any], float]:
    from agents.copywriter import run_copywriter

    generation = await run_copywriter(params["slug"])
    return {"slug": params["slug"], "attempts": generation.attempts, "usage": generation.usage.as_dict()}, (
        generation.usage.cost_usd
    )


# -----------------------------------------------------------------------------
# Schémas
# -----------------------------------------------------------------------------


class HuntRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    niche: str = Field(min_length=2, max_length=40, pattern=r"^[^\W_]([^\W_]|['’ -])*$")
    city: str = Field(min_length=2, max_length=60, pattern=r"^[^\W_]([^\W_]|['’ -])*$")
    max_places: int = Field(default=10, ge=1, le=50)
    generate: bool = False


class PlaceSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    # Nom d'enseigne : lettres, chiffres et ponctuation courante (« L'Atelier & Co. »), jamais de caractère de contrôle.
    name: str = Field(min_length=2, max_length=80, pattern=r"^[^\W_]([^\W_]|['’ &.,+/()-])*$")
    city: str = Field(min_length=2, max_length=60, pattern=r"^[^\W_]([^\W_]|['’ -])*$")


class PlaceCandidateOut(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, alias_generator=to_camel)

    place_id: str
    title: str
    address: str | None = None
    category: str | None = None
    website: str | None = None


class PlaceSearchOut(BaseModel):
    candidates: list[PlaceCandidateOut]


class BudgetSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, populate_by_name=True, alias_generator=to_camel)

    monthly_budget_usd: float = Field(ge=0.5, le=1000, allow_inf_nan=False)
    block_at_limit: bool

    @field_validator("monthly_budget_usd")
    @classmethod
    def _two_decimals(cls, v: float) -> float:
        if Decimal(str(v)) != Decimal(str(v)).quantize(Decimal("0.01")):
            raise ValueError("2 décimales au plus")
        return v


UUID_PATTERN = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
COMMITMENT_MAX_AGE = timedelta(days=30)
COMMITMENT_FUTURE_TOLERANCE = timedelta(minutes=2)
COMMITMENT_DELETE_WINDOW = timedelta(hours=24)


class CommitmentIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, populate_by_name=True, alias_generator=to_camel)

    business_id: Annotated[str, Field(pattern=UUID_PATTERN)] | None
    kind: CommitmentKind
    received_at: datetime | None = None
    note: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    message_id: Annotated[str, Field(pattern=UUID_PATTERN)] | None = None

    @field_validator("received_at", mode="before")
    @classmethod
    def _received_at(cls, value: object) -> object:
        if isinstance(value, str):
            try:
                value = datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError as exc:
                raise ValueError("Date ISO 8601 attendue") from exc
        if isinstance(value, datetime) and value.tzinfo is None:
            raise ValueError("La date doit porter un fuseau horaire")
        return value

    @field_validator("note")
    @classmethod
    def _note(cls, value: str | None) -> str | None:
        return None if value is None else check_no_control_chars(value)


_NAME_PATTERN = r"^[^\W_]([^\W_]|['’ -])*$"  # même motif que HuntRequest


class _Camel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, populate_by_name=True, alias_generator=to_camel,
                              str_strip_whitespace=True)


class AddBusinessRequest(_Camel):
    """Ajout d'un commerce par son identifiant de fiche Google (jamais un lien : pas de résolution d'URL côté serveur)."""

    place_id: Annotated[str, Field(pattern=PLACE_ID_PATTERN, max_length=300)]
    niche: str = Field(min_length=2, max_length=40, pattern=_NAME_PATTERN)
    source: Literal["MANUAL", "INBOUND"]
    contact_request_id: Annotated[str, Field(pattern=UUID_PATTERN)] | None = None

    @model_validator(mode="after")
    def _request_only_for_inbound(self) -> AddBusinessRequest:
        if self.contact_request_id is not None and self.source != "INBOUND":
            raise ValueError("contactRequestId n'est autorisé que pour la source INBOUND")
        if self.source == "INBOUND" and self.contact_request_id is None:
            # Sans message reçu, le SMS dirait « suite à votre message » : fausse source du numéro (§8).
            raise ValueError("la source INBOUND exige contactRequestId (message reçu sur le site)")
        return self


class AutopilotSettingsIn(_Camel):
    enabled: bool
    run_hour: int = Field(ge=6, le=17)
    daily_cap_usd: float = Field(ge=0.05, le=5, allow_inf_nan=False)
    outreach_limit: int = Field(ge=0, le=20)

    @field_validator("daily_cap_usd")
    @classmethod
    def _two_decimals(cls, v: float) -> float:
        if Decimal(str(v)) != Decimal(str(v)).quantize(Decimal("0.01")):
            raise ValueError("2 décimales au plus")
        return v


class AutopilotTargetIn(_Camel):
    niche: str = Field(min_length=2, max_length=40, pattern=_NAME_PATTERN)
    city: str = Field(min_length=2, max_length=60, pattern=_NAME_PATTERN)
    max_places: int = Field(default=10, ge=1, le=20)
    generate: bool = True


class AutopilotTargetPatch(_Camel):
    enabled: bool | None = None
    max_places: int | None = Field(default=None, ge=1, le=20)
    generate: bool | None = None

    @model_validator(mode="after")
    def _not_empty(self) -> AutopilotTargetPatch:
        if self.enabled is None and self.max_places is None and self.generate is None:
            raise ValueError("Aucune modification fournie")
        return self


class OutreachRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=10, ge=1, le=20)


class JobOut(BaseModel):
    job: Job


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    thread_key: str = Field(pattern=THREAD_RE.pattern, max_length=50)
    message: str = Field(min_length=1, max_length=4000)


class ChatOut(BaseModel):
    replies: list[dict[str, Any]]
    cost_usd: float


class EditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    request: str = Field(min_length=1, max_length=2000)


class SandboxRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    slug: str
    instructions: str
    request: str | None = None


class CallSummaryRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    notes: str


class ApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # clé = index de l'opération (champ "index" d'un change éditable), valeur = texte remplaçant.
    overrides: dict[Annotated[str, Field(pattern=r"^[0-9]{1,3}$")], Annotated[str, Field(max_length=2000)]] = Field(
        default_factory=dict, max_length=30
    )


class LayoutRequest(BaseModel):
    """Corps de ``PUT /businesses/{slug}/layout`` (camelCase). Les règles croisées (photos, avis…) sont vérifiées
    par ``SiteConfig`` sur le site fusionné."""

    model_config = ConfigDict(
        strict=True, extra="forbid", alias_generator=to_camel, validate_by_alias=True, validate_by_name=True
    )

    archetype: Archetype
    accent_color: HexColor | None = None
    sections: list[Section] = Field(max_length=20)
    # Absent du corps = composition inchangée ; null = retirée ; valeur = appliquée (voir ``model_fields_set``).
    composition: Composition | None = None


class _CamelBody(BaseModel):
    model_config = ConfigDict(
        strict=True, extra="forbid", alias_generator=to_camel, validate_by_alias=True, validate_by_name=True
    )


class FocalPointsRequest(_CamelBody):
    """Corps de ``PUT /businesses/{slug}/focal-points`` : remplace toute la carte (``{}`` = tout recentrer)."""

    focal_points: dict[HttpsUrl, FocalPoint] = Field(max_length=MAX_FOCAL_POINTS)


class FlashBannerRequest(_CamelBody):
    """Corps de ``PUT /businesses/{slug}/flash-banner`` : ``banner`` null = retirer le bandeau."""

    banner: FlashBanner | None


class FaqRequest(_CamelBody):
    """Corps de ``PUT /businesses/{slug}/faq`` : 0 à 8 questions (la section n'est affichée qu'à partir de 3)."""

    items: list[FaqItem] = Field(max_length=MAX_FAQ_ITEMS)


class ReviewPick(_CamelBody):
    """Un avis choisi : son numéro dans ``raw_data.reviews`` et le texte vu dans le QG (contrôle, jamais écrit)."""

    id: int = Field(ge=0, le=49)
    text: str = Field(max_length=2000)


class FeaturedReviewsBody(_CamelBody):
    """Corps de ``PUT /businesses/{slug}/reviews`` : avis Google à afficher, dans l'ordre (0 à 6)."""

    reviews: list[ReviewPick] = Field(max_length=MAX_CHOSEN_REVIEWS)


class QuoteRequestBody(_CamelBody):
    """Corps de ``PUT /businesses/{slug}/quote-request`` : formulaire de devis activé ou coupé + prestations."""

    enabled: bool
    services: list[str] = Field(max_length=MAX_QUOTE_SERVICES)

    @field_validator("services")
    @classmethod
    def _clean(cls, value: list[str]) -> list[str]:
        cleaned = [check_no_control_chars(v.strip()) for v in value]
        if any(not 1 <= len(v) <= 60 for v in cleaned):
            raise ValueError("chaque prestation fait entre 1 et 60 caractères")
        if len(set(cleaned)) != len(cleaned):
            raise ValueError("chaque prestation une seule fois")
        return cleaned


ModuleKeyPath = Annotated[str, Path(pattern=r"^[a-z_]{1,40}$")]


class PhotoUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=200)
    content_type: Literal["image/jpeg", "image/png", "image/webp"]
    data_base64: str = Field(min_length=1)


MERCHANT_PHOTOS_PER_DAY = 10
# Bibliothèque : le commerçant n'envoie plus au-delà de 30 photos ajoutées (10 places restent au fondateur, MAX_UPLOADS).
MERCHANT_LIBRARY_MAX = 30
MERCHANT_COOLDOWN_SECONDS = 5.0
MERCHANT_EXPORT_COOLDOWN_SECONDS = 60.0
MAX_MERCHANT_BANNER_BYTES = 4096
_BANNER_LINK_RE = re.compile(
    r"https?://|www\.|\b[a-z0-9-]+\.(?:fr|com|net|org|io|eu|be|ch|info|biz|co|app|shop|store|site|online"
    r"|xyz|paris|bzh|me|ly|link|gl|gg|to|tv|cc|ai|top|club|pro|live|page|web|dev|re|lu|ca|de|es|it|uk|us)\b",
    re.IGNORECASE,
)


class MerchantBanner(BaseModel):
    """Bandeau de fermeture saisi par le commerçant (camelCase). Messages en français, affichés tels quels."""

    model_config = ConfigDict(extra="forbid", strict=True)

    text: str
    ends_on: str = Field(alias="endsOn", pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")

    @field_validator("text")
    @classmethod
    def _check_text(cls, value: str) -> str:
        # NFKC : les variantes (pleine chasse, exposants…) redeviennent des lettres ordinaires avant le filtre de liens.
        text = unicodedata.normalize("NFKC", value).strip()
        if any(ord(c) < 32 or ord(c) == 127 or unicodedata.category(c) in ("Cc", "Cf", "Co", "Cs") for c in text):
            raise ValueError("Le texte ne doit pas contenir de retour à la ligne ni de caractère spécial.")
        if not 3 <= len(text) <= 140:
            raise ValueError("Le texte doit faire entre 3 et 140 caractères.")
        if _BANNER_LINK_RE.search(text):
            raise ValueError("Le texte ne doit contenir aucun lien ni adresse de site.")
        return text

    @field_validator("ends_on")
    @classmethod
    def _check_date(cls, value: str) -> str:
        from core.layout import paris_today

        try:
            end = datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError as exc:
            raise ValueError("Date de fin invalide.") from exc
        today = paris_today()
        if end < today:
            raise ValueError("La date de fin est déjà passée.")
        if end > today + timedelta(days=60):
            raise ValueError("La date de fin doit être dans les 60 prochains jours.")
        return value


class MerchantBannerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    banner: MerchantBanner | None


def validation_message(exc: ValidationError) -> str:
    parts = []
    for e in exc.errors()[:3]:
        msg = str(e["msg"]).removeprefix("Value error, ")
        parts.append(msg if e["type"] == "value_error" else f"{'.'.join(str(p) for p in e['loc'])} : {msg}")
    return "; ".join(parts)


async def read_bounded_body(request: Request, limit: int, message: str) -> bytes:
    """Corps lu à la main : refusé (413) dès qu'il dépasse ``limit``, avant tout décodage ou validation."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, message)
    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():  # coupé dès le dépassement, même sans Content-Length
        received += len(chunk)
        if received > limit:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, message)
        chunks.append(chunk)
    return b"".join(chunks)


class JobsOut(BaseModel):
    jobs: list[Job]


# -----------------------------------------------------------------------------
# Application
# -----------------------------------------------------------------------------


PARIS = ZoneInfo("Europe/Paris")


def start_of_day_paris() -> datetime:
    """Minuit à Paris (en UTC) : la « journée » budgétaire est celle du fondateur, pas celle d'UTC."""
    return datetime.now(PARIS).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


def get_store(request: Request) -> JobStore:
    job_store: JobStore = request.app.state.store
    return job_store


def get_concierge(request: Request) -> ConciergeService:
    concierge: ConciergeService = request.app.state.concierge
    return concierge


def get_chat(request: Request) -> ChatService:
    chat: ChatService = request.app.state.chat
    return chat


# Au niveau module : FastAPI résout ces annotations par leur nom (annotations différées).
Store = Annotated[JobStore, Depends(get_store)]
Chat = Annotated[ChatService, Depends(get_chat)]
Concierge = Annotated[ConciergeService, Depends(get_concierge)]
Slug = Annotated[str, Path(pattern=SLUG_PATTERN, max_length=63)]
TargetId = Annotated[str, Path(pattern=UUID_PATTERN)]
Admin = Annotated[str | None, Header(alias="X-Vitro-Admin", max_length=254)]
MerchantToken = Annotated[str | None, Header(alias="X-Merchant-Token", max_length=200)]


def create_app(
    *,
    store: JobStore | None = None,
    hunt_runner: Runner = run_hunt_job,
    generate_runner: Runner = run_generate_job,
    outreach_runner: Runner = run_outreach_job,
    add_business_runner: Runner = run_add_business_job,
    place_searcher: PlaceSearcher = run_place_search,
    score_lookup: ScoreLookup = lookup_sellability_score,
    chat: ChatService | None = None,
    concierge: ConciergeService | None = None,
    agent_gate: AgentGate | None = None,
    push_store: PushStore | None = None,
    obligations_store: ObligationsStore | None = None,
    budget_store: BudgetStore | None = None,
    commitments_store: CommitmentsStore | None = None,
    sandbox: SandboxService | None = None,
    merchant_store: MerchantLinkStore | None = None,
    export_source: ExportSource | None = None,
    autopilot_store: AutopilotStore | None = None,
    autopilot_loop_enabled: bool | None = None,
) -> FastAPI:
    # Base réelle (aucun store injecté) : contrôle réel ; sinon (tests) aucun accès base sauf gate explicite.
    gate: AgentGate | None = agent_gate if agent_gate is not None else (SupabaseAgentGate() if store is None else None)
    running: set[asyncio.Task[None]] = set()
    launch_lock = asyncio.Lock()  # vérifications + création atomiques (un seul worker uvicorn)
    autopilot_lock = asyncio.Lock()  # un seul passage de l'Autopilote à la fois (boucle ou run-now)
    # Boucle de fond : active par défaut seulement sur la base réelle (aucun store injecté), jamais dans les tests.
    run_autopilot_loop = autopilot_loop_enabled if autopilot_loop_enabled is not None else store is None

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if store is None or chat is None or concierge is None:
            from agents.concierge import supabase_concierge
            from core.chat import SupabaseChatRepository
            from core.database import get_supabase
            from core.llm import get_llm

            db = await get_supabase()
        app.state.store = store if store is not None else SupabaseJobStore(db)
        app.state.chat = chat if chat is not None else ChatService(SupabaseChatRepository(db), get_llm())
        app.state.concierge = concierge if concierge is not None else supabase_concierge(db, get_llm())
        # Bac à sable : injecté (tests) ou réel si la base l'est ; sinon indisponible (503), jamais d'accès base caché.
        app.state.sandbox = sandbox if sandbox is not None else (
            SandboxService(SupabaseSandboxRepository(db), get_llm()) if store is None or chat is None or concierge is None
            else None
        )
        stale = await app.state.store.fail_unfinished(SERVER_RESTART_ERROR)
        if stale:
            logger.warning("%s mission(s) interrompue(s) marquée(s) en échec", stale)
        notifier_task: asyncio.Task[None] | None = None
        if store is None and push_store is None:  # base réelle uniquement (jamais dans les tests)
            from core.notifier import start_notifier

            notifier_task = start_notifier(db, await get_push_store())
        autopilot_task: asyncio.Task[None] | None = None
        if run_autopilot_loop:
            autopilot_task = asyncio.create_task(
                autopilot_loop(lambda: autopilot_pass(app.state.store, force=False), TICK_SECONDS),
                name="autopilot",
            )
        yield
        if autopilot_task is not None:
            autopilot_task.cancel()
            await asyncio.gather(autopilot_task, return_exceptions=True)
        if notifier_task is not None:
            from core.notifier import stop_notifier

            await stop_notifier(notifier_task)
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)

    async def get_push_store() -> PushStore:
        if push_store is not None:
            return push_store
        from core.database import get_supabase
        from core.push import SupabasePushStore

        return SupabasePushStore(await get_supabase())

    async def get_obligations_store() -> ObligationsStore:
        if obligations_store is not None:
            return obligations_store
        from core.database import get_supabase
        from core.obligations_repo import SupabaseObligationsStore

        return SupabaseObligationsStore(await get_supabase())

    memory_budget = MemoryBudgetStore()

    async def get_budget_store() -> BudgetStore:
        if budget_store is not None:
            return budget_store
        if store is not None:  # tests : jamais d'accès à la vraie base
            return memory_budget
        from core.budget_repo import SupabaseBudgetStore
        from core.database import get_supabase

        return SupabaseBudgetStore(await get_supabase())

    memory_commitments = MemoryCommitmentsStore()

    async def get_commitments_store() -> CommitmentsStore:
        if commitments_store is not None:
            return commitments_store
        if store is not None:  # tests : jamais d'accès à la vraie base
            return memory_commitments
        from core.commitments_repo import SupabaseCommitmentsStore
        from core.database import get_supabase

        return SupabaseCommitmentsStore(await get_supabase())

    memory_autopilot = MemoryAutopilotStore()

    async def get_autopilot_store() -> AutopilotStore:
        if autopilot_store is not None:
            return autopilot_store
        if store is not None:  # tests : jamais d'accès à la vraie base
            return memory_autopilot
        from core.autopilot import SupabaseAutopilotRepository
        from core.database import get_supabase

        return SupabaseAutopilotRepository(await get_supabase())

    async def read_budget_settings() -> BudgetSettings:
        """Réglages du budget ; lecture en échec = défauts (15 $, blocage) : échec fermé."""
        try:
            return await (await get_budget_store()).get_settings()
        except Exception:  # noqa: BLE001
            logger.warning("Budget : lecture des réglages en échec, défauts appliqués", exc_info=True)
            return BudgetSettings()

    app = FastAPI(title="Vitro API", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None)

    def require_dashboard(authorization: Annotated[str | None, Header()] = None) -> None:
        secret = get_settings().dashboard_api_secret
        if secret is None or len(secret.get_secret_value()) < 32:  # jamais de secret vide ou faible
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "VITRO_DASHBOARD_API_SECRET non configuré")
        expected = f"Bearer {secret.get_secret_value()}".encode()
        if not hmac.compare_digest((authorization or "").encode(), expected):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Non autorisé")

    protected = [Depends(require_dashboard)]

    async def check_budget(job_store: JobStore, estimate: float) -> None:
        today = start_of_day_paris()
        spent = await job_store.spent_since(today)
        budget = get_settings().daily_budget_usd
        if spent + estimate > budget:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                f"Budget du jour dépassé : {spent:.2f} $ dépensés + ~{estimate:.2f} $ estimés > {budget:.2f} $.",
            )
        monthly = await read_budget_settings()
        if monthly.block_at_limit:
            spent_month = await job_store.spent_since(start_of_month_paris(datetime.now(UTC)))
            limit = float(monthly.monthly_budget_usd)
            if spent_month + estimate > limit:
                raise HTTPException(
                    status.HTTP_429_TOO_MANY_REQUESTS,
                    f"Budget du mois dépassé : {spent_month:.2f} $ dépensés + ~{estimate:.2f} $ estimés > {limit:.2f} $. "
                    "Modifiable dans Finances.",
                )

    async def fail(job_store: JobStore, job: Job, error: str, *, count_for_breaker: bool = False) -> None:
        # Coût réservé conservé : une mission en échec a pu dépenser (ex. Apify avant un crash).
        try:
            await job_store.finish(job.id, status="FAILED", result=None, error=error[:500], cost_usd=job.cost_usd)
        except Exception:  # noqa: BLE001 — base injoignable : le nettoyage au démarrage prendra le relais
            logger.exception("Impossible de marquer la mission %s en échec", job.id)
            return
        if count_for_breaker and gate is not None:
            await trip_breaker_if_needed(job_store, job, error)

    async def trip_breaker_if_needed(job_store: JobStore, job: Job, error: str) -> None:
        """Pause l'agent après 3 échecs consécutifs ; toute erreur ici est loguée sans perdre l'échec."""
        assert gate is not None
        try:
            # Les interruptions serveur sont sautées (ni échec ni réussite de l'agent).
            recent = await job_store.recent_finished(job.agent_name, BREAKER_LOOKBACK)
            last = [j for j in recent if j.kind != "SANDBOX"
                    and not (j.error or "").startswith((SERVER_STOP_ERROR, SERVER_RESTART_ERROR))]
            last = last[:BREAKER_THRESHOLD]
            if len(last) < BREAKER_THRESHOLD or any(j.status != "FAILED" for j in last):
                return
            await gate.pause(job.agent_name)
            logger.warning("Agent %s mis en pause automatiquement après %s échecs consécutifs",
                           job.agent_name, BREAKER_THRESHOLD)
            message = error[: 500 - len(BREAKER_SUFFIX)] + BREAKER_SUFFIX
            await job_store.finish(job.id, status="FAILED", result=None, error=message, cost_usd=job.cost_usd)
        except Exception:  # noqa: BLE001 — le contrôle ne doit jamais empêcher d'enregistrer l'échec
            logger.exception("Coupe-circuit : contrôle impossible pour l'agent %s", job.agent_name)

    async def execute(job_store: JobStore, job: Job, runner: Runner) -> None:
        limit = job_time_limit(job.kind, job.params)
        try:
            async with asyncio.timeout(limit) as deadline:
                await job_store.mark_running(job.id)
                result, cost = await runner(job.params)
        except asyncio.CancelledError:
            await fail(job_store, job, SERVER_STOP_ERROR)
            raise
        except TimeoutError as exc:
            if not deadline.expired():  # TimeoutError levée par le runner lui-même (réseau, etc.)
                logger.exception("Mission %s (%s) en échec", job.id, job.kind)
                await fail(job_store, job, str(exc) or type(exc).__name__, count_for_breaker=True)
                return
            logger.error("Mission %s (%s) arrêtée : durée maximale dépassée", job.id, job.kind)
            minutes = round(limit / 60)
            await fail(job_store, job, f"Mission arrêtée : durée maximale de {minutes} min dépassée.",
                       count_for_breaker=True)
            return
        except Exception as exc:  # noqa: BLE001 — toute erreur d'agent doit finir en FAILED, jamais en RUNNING
            logger.exception("Mission %s (%s) en échec", job.id, job.kind)
            # Saisie invalide (commerce introuvable) ou agent déjà en pause : pas une panne de l'agent.
            counts = not isinstance(exc, (LookupError, AgentDisabledError))
            await fail(job_store, job, str(exc) or type(exc).__name__, count_for_breaker=counts)
            return
        await job_store.finish(job.id, status="SUCCEEDED", result=result, error=None, cost_usd=cost)

    async def launch(job_store: JobStore, *, kind: JobKind, agent: str, params: dict[str, Any],
                     admin: str | None, runner: Runner, estimate: float) -> Job:
        if gate is not None:
            try:
                enabled = await gate.is_enabled(agent)
            except Exception:  # noqa: BLE001 — table illisible : on laisse passer, le runner refera le contrôle
                logger.exception("Lecture de l'état de l'agent %s impossible", agent)
                enabled = True
            if not enabled:
                raise HTTPException(status.HTTP_409_CONFLICT, AGENT_PAUSED_DETAIL)
        async with launch_lock:
            if await job_store.has_active(kind):
                raise HTTPException(status.HTTP_409_CONFLICT, "Une mission de ce type est déjà en cours.")
            await check_budget(job_store, estimate)
            job = await job_store.create(
                agent_name=agent, kind=kind, params=params, requested_by=admin, reserved_cost_usd=estimate
            )
        task = asyncio.create_task(execute(job_store, job, runner))
        running.add(task)
        task.add_done_callback(running.discard)
        return job

    @app.get("/health")
    async def health() -> dict[str, str]:
        # Public : aucun détail, seulement un indicateur global.
        return {"status": "ok", "config": "incomplete" if config_issues(get_settings()) else "complete"}

    config_cache: dict[str, Any] = {}

    async def fetch_site_issues() -> tuple[list[str] | None, bool]:
        """(problèmes du site | None, site joignable). Jamais d'exception."""
        settings = get_settings()
        secret = settings.revalidate_secret
        if secret is None or not secret.get_secret_value().strip():
            return None, False
        url = f"{str(settings.site_template_url).rstrip('/')}/api/sante"
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                response = await client.get(url, headers={"Authorization": f"Bearer {secret.get_secret_value()}"})
            response.raise_for_status()
            data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("Contrôle de config du site impossible : %s", type(exc).__name__)
            return None, False
        issues = data.get("issues") if isinstance(data, dict) else None
        if isinstance(issues, list) and all(isinstance(i, str) for i in issues):
            return [i[:200] for i in issues[:20]], True  # bornes : texte venu d'un autre service
        return None, True

    @app.get("/config/check", dependencies=protected)
    async def check_config() -> dict[str, Any]:
        cached = config_cache.get("value")
        # Un échec (site injoignable) n'est gardé que 30 s : le bandeau se corrige vite après réparation.
        ttl = CONFIG_CHECK_TTL_SECONDS if cached is not None and cached["siteReachable"] else 30
        if cached is not None and time.monotonic() - config_cache["at"] < ttl:
            return cached  # type: ignore[no-any-return]
        site, reachable = await fetch_site_issues()
        value = {"backend": config_issues(get_settings()), "site": site, "siteReachable": reachable}
        config_cache.update(value=value, at=time.monotonic())
        return value

    @app.post("/missions/hunt", status_code=status.HTTP_202_ACCEPTED, dependencies=protected)
    async def start_hunt(body: HuntRequest, job_store: Store, admin: Admin = None) -> JobOut:
        estimate = body.max_places * (EST_COST_PER_PLACE + (EST_COST_PER_SITE if body.generate else 0.0))
        job = await launch(job_store, kind="HUNT", agent="HUNTER", params=body.model_dump(), admin=admin,
                           runner=hunt_runner, estimate=estimate)
        return JobOut(job=job)

    @app.post("/places/search", dependencies=protected)
    async def search_places_route(body: PlaceSearchRequest, job_store: Store, admin: Admin = None) -> PlaceSearchOut:
        """Candidats Google Maps (5 au plus) pour « Ajouter un commerce » : coût réservé puis compté sur le budget du
        jour comme une mission (ligne agent_jobs PLACE_SEARCH), sans toucher au coupe-circuit."""
        if gate is not None:
            try:
                enabled = await gate.is_enabled("HUNTER")
            except Exception:  # noqa: BLE001 — table illisible : on laisse passer
                logger.exception("Lecture de l'état de l'agent HUNTER impossible")
                enabled = True
            if not enabled:
                raise HTTPException(status.HTTP_409_CONFLICT, AGENT_PAUSED_DETAIL)
        async with launch_lock:
            await check_budget(job_store, EST_COST_PLACE_SEARCH)
            try:
                job = await job_store.create(agent_name="HUNTER", kind="PLACE_SEARCH", params=body.model_dump(),
                                             requested_by=admin, reserved_cost_usd=EST_COST_PLACE_SEARCH)
            except Exception as exc:
                if is_check_violation_error(exc):
                    raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, MIGRATION_034_JOBS_HINT) from exc
                raise
        reserved = job.cost_usd  # en cas d'échec le coût réservé est conservé (Apify a pu facturer)
        try:
            await job_store.mark_running(job.id)
            async with asyncio.timeout(PLACE_SEARCH_TIMEOUT_S):
                candidates, cost = await place_searcher(body.name, body.city)
        except asyncio.CancelledError:
            await job_store.finish(job.id, status="FAILED", result=None, error=SERVER_STOP_ERROR, cost_usd=reserved)
            raise
        except TimeoutError as exc:
            await job_store.finish(job.id, status="FAILED", result=None, error="Recherche trop longue.",
                                   cost_usd=reserved)
            raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, "La recherche Google Maps a dépassé le délai.") from exc
        except Exception as exc:  # noqa: BLE001 — Apify / réseau : 502 lisible, détails dans les logs seulement
            logger.warning("Recherche de fiches en échec : %s", type(exc).__name__)
            await job_store.finish(job.id, status="FAILED", result=None, error=type(exc).__name__, cost_usd=reserved)
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Recherche Google Maps indisponible.") from exc
        await job_store.finish(job.id, status="SUCCEEDED", result={"candidates": len(candidates)}, error=None,
                               cost_usd=cost)
        return PlaceSearchOut(candidates=candidates[:5])

    @app.post("/businesses/manual", status_code=status.HTTP_202_ACCEPTED, dependencies=protected)
    async def start_add_business(body: AddBusinessRequest, job_store: Store, admin: Admin = None) -> JobOut:
        try:
            job = await launch(job_store, kind="ADD_BUSINESS", agent="HUNTER", params=body.model_dump(), admin=admin,
                               runner=add_business_runner, estimate=EST_COST_PER_PLACE)
        except HTTPException:
            raise
        except Exception as exc:
            if is_check_violation_error(exc):
                raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, MIGRATION_034_JOBS_HINT) from exc
            raise
        return JobOut(job=job)

    @app.post("/businesses/{slug}/generate", status_code=status.HTTP_202_ACCEPTED, dependencies=protected)
    async def start_generate(
        slug: Annotated[str, Path(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=63)],
        job_store: Store,
        admin: Admin = None,
        force: bool = False,
    ) -> JobOut:
        if not force:
            from agents.hunter import SELLABILITY_THRESHOLD

            try:
                score = await score_lookup(slug)
            except Exception as exc:  # noqa: BLE001 — base illisible : on ne lance pas une génération payante à l'aveugle
                logger.warning("Score de %s illisible : %s", slug, exc)
                raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Score de vendabilité illisible") from exc
            if score is not None and score < SELLABILITY_THRESHOLD:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"score {score}/100 < {SELLABILITY_THRESHOLD} : confirmez pour générer quand même",
                )
        job = await launch(job_store, kind="GENERATE_SITE", agent="COPYWRITER", params={"slug": slug}, admin=admin,
                           runner=generate_runner, estimate=EST_COST_PER_SITE)
        return JobOut(job=job)

    @app.post("/missions/outreach", status_code=status.HTTP_202_ACCEPTED, dependencies=protected)
    async def start_outreach(body: OutreachRequest, job_store: Store, admin: Admin = None) -> JobOut:
        job = await launch(job_store, kind="OUTREACH", agent="OUTREACH", params=body.model_dump(), admin=admin,
                           runner=outreach_runner, estimate=body.limit * EST_COST_PER_MESSAGE)
        return JobOut(job=job)

    # ------------------------------------------------------------------ Autopilote
    async def autopilot_launcher(job_store: JobStore, kind: Literal["HUNT", "OUTREACH"], params: dict[str, Any],
                                 estimate: float) -> Job:
        """Même chemin que les routes de missions (budgets, verrou, coupe-circuit) ; lève HTTPException si refusé."""
        if kind == "HUNT":
            return await launch(job_store, kind="HUNT", agent="HUNTER", params=params, admin=AUTOPILOT_REQUESTER,
                                runner=hunt_runner, estimate=estimate)
        return await launch(job_store, kind="OUTREACH", agent="OUTREACH", params=params, admin=AUTOPILOT_REQUESTER,
                            runner=outreach_runner, estimate=estimate)

    async def autopilot_notify(title: str, body: str) -> None:
        """Web Push au fondateur (nombres seulement) ; jamais bloquant."""
        if push_store is None and store is not None:  # tests : jamais d'accès à la vraie base
            return
        try:
            from integrations.webpush import PushPayload, broadcast, push_available

            if not push_available():
                return
            await broadcast(await get_push_store(), PushPayload(title=title[:120], body=body[:300], url="/"))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Notification de l'Autopilote non envoyée (%s)", type(exc).__name__)

    async def autopilot_pass(job_store: JobStore, *, force: bool) -> Any:
        async with autopilot_lock:
            return await run_autopilot(
                store=await get_autopilot_store(),
                launcher=lambda kind, params, est: autopilot_launcher(job_store, kind, params, est),
                notify=autopilot_notify,
                force=force,
            )

    def settings_out(s: AutopilotSettings) -> dict[str, Any]:
        return {"enabled": s.enabled, "runHour": s.run_hour, "dailyCapUsd": float(s.daily_cap_usd),
                "outreachLimit": s.outreach_limit, "lastRunOn": s.last_run_on.isoformat() if s.last_run_on else None}

    def target_out(t: Any) -> dict[str, Any]:
        return {"id": t.id, "niche": t.niche, "city": t.city, "maxPlaces": t.max_places, "generate": t.generate,
                "enabled": t.enabled, "lastRunAt": t.last_run_at.isoformat() if t.last_run_at else None,
                "createdAt": t.created_at.isoformat()}

    @app.get("/autopilot", dependencies=protected)
    async def get_autopilot() -> dict[str, Any]:
        try:
            ap = await get_autopilot_store()
            settings = await ap.get_settings()
            targets = await ap.list_targets()
            runs = await ap.recent_runs(RECENT_RUNS)
        except Exception as exc:  # noqa: BLE001 — jamais de valeurs inventées
            logger.warning("Autopilote : lecture impossible (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Autopilote illisible") from None
        next_at = next_run_at(settings, datetime.now(UTC))
        return {
            "settings": settings_out(settings),
            "targets": [target_out(t) for t in targets],
            "nextRunAt": next_at.isoformat() if next_at else None,
            "runs": [{"id": j.id, "kind": j.kind, "status": j.status, "costUsd": j.cost_usd, "params": j.params,
                      "result": j.result, "error": j.error, "createdAt": j.created_at.isoformat(),
                      "finishedAt": j.finished_at.isoformat() if j.finished_at else None} for j in runs],
        }

    @app.put("/autopilot/settings", dependencies=protected)
    async def put_autopilot_settings(body: AutopilotSettingsIn) -> dict[str, Any]:
        try:
            ap = await get_autopilot_store()
            await ap.update_settings(enabled=body.enabled, run_hour=body.run_hour,
                                     daily_cap_usd=Decimal(str(body.daily_cap_usd)), outreach_limit=body.outreach_limit)
            return settings_out(await ap.get_settings())
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : écriture des réglages impossible (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Autopilote indisponible") from None

    @app.post("/autopilot/targets", dependencies=protected, status_code=status.HTTP_201_CREATED)
    async def post_autopilot_target(body: AutopilotTargetIn) -> dict[str, Any]:
        try:
            created = await (await get_autopilot_store()).add_target(
                niche=body.niche, city=body.city, max_places=body.max_places, generate=body.generate)
        except TargetLimitError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
        except DuplicateTargetError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : ajout de cible impossible (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Autopilote indisponible") from None
        return target_out(created)

    @app.patch("/autopilot/targets/{target_id}", dependencies=protected)
    async def patch_autopilot_target(target_id: TargetId, body: AutopilotTargetPatch) -> dict[str, Any]:
        try:
            updated = await (await get_autopilot_store()).update_target(
                target_id, enabled=body.enabled, max_places=body.max_places, generate=body.generate)
        except TargetNotFoundError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : modification de cible impossible (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Autopilote indisponible") from None
        return target_out(updated)

    @app.delete("/autopilot/targets/{target_id}", dependencies=protected, status_code=status.HTTP_204_NO_CONTENT)
    async def delete_autopilot_target(target_id: TargetId) -> Response:
        try:
            await (await get_autopilot_store()).delete_target(target_id)
        except TargetNotFoundError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Autopilote : suppression de cible impossible (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Autopilote indisponible") from None
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    autopilot_last_manual: list[float] = []

    @app.post("/autopilot/run-now", dependencies=protected, status_code=status.HTTP_202_ACCEPTED)
    async def autopilot_run_now(job_store: Store) -> dict[str, Any]:
        now = time.monotonic()
        if autopilot_last_manual and now - autopilot_last_manual[0] < RUN_NOW_COOLDOWN_SECONDS:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez une minute entre deux lancements.")
        autopilot_last_manual[:] = [now]
        report = await autopilot_pass(job_store, force=True)
        if not report.ran:
            reasons = {"disabled": "Autopilote désactivé", "settings_unreadable": "Autopilote illisible",
                       "spent_unreadable": "Autopilote illisible",
                       "cap_reached": "Plafond du jour de l'Autopilote atteint"}
            unreadable = report.reason in ("settings_unreadable", "spent_unreadable")
            code = status.HTTP_503_SERVICE_UNAVAILABLE if unreadable else status.HTTP_409_CONFLICT
            raise HTTPException(code, reasons.get(report.reason, "Rien lancé"))
        return {"huntLaunched": report.hunt_launched, "huntPlaces": report.hunt_places,
                "outreachLaunched": report.outreach_launched, "outreachRequested": report.outreach_requested}

    @app.post("/chat", dependencies=protected)
    async def post_chat(body: ChatRequest, job_store: Store, chat_service: Chat, admin: Admin = None) -> ChatOut:
        try:
            prepared = await chat_service.prepare(body.thread_key, body.message)
        except ChatError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        try:
            # Contrôle + réservation atomiques (même verrou que les missions) : pas de dépassement par
            # envois simultanés. Les réponses (10-60 s) sont produites hors du verrou.
            async with launch_lock:
                await check_budget(job_store, prepared.estimate_usd)
                admin_message_id = await chat_service.reserve(prepared, admin)
            result = await chat_service.send(body.thread_key, body.message, admin, prepared,
                                             admin_message_id=admin_message_id, reserved=True)
        except ChatError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        return ChatOut(replies=result.replies, cost_usd=round(result.cost_usd, 4))

    async def run_reserved(job_store: JobStore, *, params: dict[str, Any], admin: str | None, estimate: float,
                           prepare: Callable[[], Awaitable[Any]], kind: JobKind = "EDIT_SITE",
                           agent_name: str = "CONCIERGE") -> Job:
        """Contrôle de budget + réservation atomiques (ligne agent_jobs RUNNING, agent CONCIERGE par défaut, ``kind``
        EDIT_SITE par défaut). ``prepare`` s'exécute sous le verrou, avant la réservation (404/409 sans coût)."""
        async with launch_lock:
            await prepare()
            await check_budget(job_store, estimate)
            job = await job_store.create(agent_name=agent_name, kind=kind, params=params, requested_by=admin,
                                         reserved_cost_usd=estimate)
            await job_store.mark_running(job.id)
        return job

    async def settle(job_store: JobStore, job: Job, exc: BaseException | None, cost: float | None) -> None:
        try:
            if exc is None:
                await job_store.finish(job.id, status="SUCCEEDED", result=None, error=None,
                                       cost_usd=job.cost_usd if cost is None else cost)
            else:
                await job_store.finish(job.id, status="FAILED", result=None, error=(str(exc) or type(exc).__name__)[:500],
                                       cost_usd=job.cost_usd if cost is None else cost)
        except Exception:  # noqa: BLE001
            logger.exception("Impossible de clôturer la mission %s", job.id)

    @app.post("/businesses/{slug}/edits", dependencies=protected)
    async def propose_edit(slug: Slug, body: EditRequest, job_store: Store, svc: Concierge, admin: Admin = None
                           ) -> dict[str, Any]:
        prepared_box: list[Any] = []

        async def prepare() -> None:
            prepared_box.append(await svc.prepare(slug))

        try:
            job = await run_reserved(job_store, params={"slug": slug, "request": body.request[:200]}, admin=admin,
                                     estimate=EST_COST_PER_EDIT, prepare=prepare)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        try:
            outcome = await svc.propose(prepared_box[0], body.request, admin)
        except asyncio.CancelledError:
            await settle(job_store, job, RuntimeError("Requête annulée."), None)
            raise
        except ConciergeError as exc:
            await settle(job_store, job, exc, exc.usage.cost_usd if exc.usage else None)
            raise HTTPException(exc.status_code, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            logger.exception("Demande de modification de %s en échec", slug)
            await settle(job_store, job, exc, None)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Erreur interne") from exc
        await settle(job_store, job, None, outcome.proposal.usage.cost_usd)
        if outcome.task is None:
            detail = " ; ".join(outcome.proposal.unsupported) or "la demande n'a produit aucune opération"
            raise HTTPException(422, f"Aucune modification possible : {detail}")
        return {"task": task_out(outcome.task)}

    call_summary_slots: dict[str, float] = {}

    @app.post("/businesses/{slug}/call-summary", dependencies=protected)
    async def call_summary(slug: Slug, request: Request, job_store: Store, svc: Concierge, admin: Admin = None
                           ) -> dict[str, Any]:
        """Résumé IA d'un appel. Les notes ne sont ni stockées, ni loguées, ni reprises dans une erreur."""
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > MAX_CALL_SUMMARY_REQUEST_BYTES:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Notes trop longues (4000 caractères maximum).")
        chunks: list[bytes] = []
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > MAX_CALL_SUMMARY_REQUEST_BYTES:
                raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Notes trop longues (4000 caractères maximum).")
            chunks.append(chunk)
        try:
            notes = CallSummaryRequest.model_validate_json(b"".join(chunks)).notes.strip()
        except ValidationError:  # message générique : le détail pydantic reprendrait la saisie
            raise HTTPException(422, "Requête invalide : {\"notes\": texte} attendu.") from None
        if not MIN_NOTES_CHARS <= len(notes) <= MAX_NOTES_CHARS:
            raise HTTPException(
                422, f"Les notes doivent faire entre {MIN_NOTES_CHARS} et {MAX_NOTES_CHARS} caractères."
            )
        prepared_box: list[Any] = []

        async def prepare() -> None:
            prepared_box.append(await svc.prepare_call_summary(slug))
            now = time.monotonic()
            last = call_summary_slots.get(slug)
            if last is not None and now - last < CALL_SUMMARY_COOLDOWN_SECONDS:
                raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez quelques secondes.")
            call_summary_slots[slug] = now

        try:
            job = await run_reserved(job_store, params={"slug": slug}, admin=admin,
                                     estimate=EST_COST_PER_CALL_SUMMARY, prepare=prepare, kind="CALL_SUMMARY")
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except HTTPException as exc:
            if exc.status_code != status.HTTP_429_TOO_MANY_REQUESTS or "Patientez" not in str(exc.detail):
                call_summary_slots.pop(slug, None)  # refus (budget...) avant tout appel : créneau libéré
            raise
        if len(call_summary_slots) > 500:
            call_summary_slots.clear()
        try:
            summary = await svc.summarize_call(prepared_box[0], notes)
        except asyncio.CancelledError:
            await settle(job_store, job, RuntimeError("Requête annulée."), None)
            raise
        except ConciergeError as exc:
            await settle(job_store, job, exc, exc.usage.cost_usd if exc.usage else None)
            raise HTTPException(exc.status_code, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            logger.error("Résumé d'appel de %s en échec (%s)", slug, type(exc).__name__)
            await settle(job_store, job, RuntimeError("Erreur interne"), None)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Erreur interne") from None
        cost = summary.usage.cost_usd if summary.usage else 0.0
        await settle(job_store, job, None, cost)
        return {
            "summary": summary.summary,
            "facts": [{"category": f.category, "fact": f.fact, "quote": f.quote} for f in summary.facts],
            "follow_up": ({"due_date": summary.follow_up.due_date, "note": summary.follow_up.note,
                           "quote": summary.follow_up.quote} if summary.follow_up else None),
            "dropped": {"facts": summary.dropped_facts, "follow_up": summary.dropped_follow_up,
                        "summary": summary.dropped_summary},
            "cost_usd": round(cost, 6),
        }

    sandbox_slots: dict[str, float] = {}

    @app.post("/agents/{name}/sandbox", dependencies=protected)
    async def agent_sandbox(name: Annotated[str, Path(max_length=20)], request: Request, job_store: Store,
                            admin: Admin = None) -> dict[str, Any]:
        """Bac à sable : rejoue un agent avec ses consignes actuelles et des consignes d'essai, sans aucune écriture
        (hors la ligne de coût agent_jobs). La consigne d'essai et la demande ne sont ni stockées, ni loguées, ni
        reprises dans une erreur."""
        if name not in SANDBOX_AGENTS:
            raise HTTPException(422, "Bac à sable disponible pour OUTREACH, COPYWRITER et CONCIERGE seulement.")
        declared = request.headers.get("content-length", "")
        too_long = "Requête trop longue."
        if declared.isdigit() and int(declared) > MAX_SANDBOX_REQUEST_BYTES:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, too_long)
        chunks: list[bytes] = []
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > MAX_SANDBOX_REQUEST_BYTES:
                raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, too_long)
            chunks.append(chunk)
        invalid = "Requête invalide : {\"slug\", \"instructions\", \"request\"} attendus."
        try:
            body = SandboxRequest.model_validate_json(b"".join(chunks))
        except ValidationError:  # message générique : le détail pydantic reprendrait la saisie
            raise HTTPException(422, invalid) from None
        if not re.fullmatch(SLUG_PATTERN, body.slug) or len(body.slug) > 63:
            raise HTTPException(422, invalid)
        if len(body.instructions) > MAX_INSTRUCTIONS_CHARS:
            raise HTTPException(422, f"Les consignes font {MAX_INSTRUCTIONS_CHARS} caractères au maximum.")
        trial_request = body.request.strip() if body.request is not None else None
        if name == "CONCIERGE":
            if trial_request is None or not MIN_REQUEST_CHARS <= len(trial_request) <= MAX_REQUEST_CHARS:
                raise HTTPException(
                    422, f"La demande du client est obligatoire ({MIN_REQUEST_CHARS} à {MAX_REQUEST_CHARS} caractères)."
                )
        elif body.request is not None:
            raise HTTPException(422, "La demande du client n'est utilisée que pour le Concierge.")
        service: SandboxService | None = request.app.state.sandbox
        if service is None:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Bac à sable indisponible.")
        prepared_box: list[Any] = []

        async def prepare() -> None:
            prepared_box.append(await service.prepare(name, body.slug))
            now = time.monotonic()
            last = sandbox_slots.get(name)
            if last is not None and now - last < SANDBOX_COOLDOWN_SECONDS:
                raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez quelques secondes.")
            sandbox_slots[name] = now

        try:
            job = await run_reserved(job_store, params={"agent": name, "slug": body.slug}, admin=admin,
                                     estimate=EST_COST_SANDBOX[name], prepare=prepare, kind="SANDBOX", agent_name=name)
        except SandboxError as exc:
            raise HTTPException(exc.status_code, str(exc)) from None
        except HTTPException as exc:
            if exc.status_code != status.HTTP_429_TOO_MANY_REQUESTS or "Patientez" not in str(exc.detail):
                sandbox_slots.pop(name, None)  # refus (budget...) avant tout appel : créneau libéré
            raise
        try:
            async with asyncio.timeout(SANDBOX_TIMEOUT_SECONDS):
                current, candidate = await asyncio.gather(
                    service.run_column(prepared_box[0], prepared_box[0].profile.instructions, trial_request),
                    service.run_column(prepared_box[0], body.instructions, trial_request),
                )
        except asyncio.CancelledError:
            await settle(job_store, job, RuntimeError("Requête annulée."), None)
            raise
        except TimeoutError:
            await settle(job_store, job, RuntimeError("Délai dépassé."), None)
            raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, "Le bac à sable a dépassé le délai.") from None
        cost = current.cost_usd + candidate.cost_usd
        if current.output is None and candidate.output is None:
            await settle(job_store, job, RuntimeError("Les deux exécutions ont échoué."), cost)
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, current.error or candidate.error or "Échec du bac à sable.")
        await settle(job_store, job, None, cost)
        return {
            "agent": name, "current": current.output, "candidate": candidate.output,
            "errors": {"current": current.error, "candidate": candidate.error}, "cost_usd": round(cost, 6),
        }

    @app.post("/edits/{task_id}/apply", dependencies=protected)
    async def apply_edit(task_id: Annotated[str, Path(pattern=r"^[0-9a-f-]{36}$")], svc: Concierge,
                         body: ApplyRequest | None = None, admin: Admin = None) -> dict[str, Any]:
        try:
            version_id = await svc.apply(task_id, body.overrides if body else None, admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "version_id": version_id}

    @app.post("/edits/{task_id}/reject", dependencies=protected)
    async def reject_edit(task_id: Annotated[str, Path(pattern=r"^[0-9a-f-]{36}$")], svc: Concierge
                          ) -> dict[str, bool]:
        try:
            await svc.reject(task_id)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True}

    @app.post("/businesses/{slug}/versions/{version_id}/restore", dependencies=protected)
    async def restore_version(slug: Slug, version_id: Annotated[str, Path(pattern=r"^[0-9a-f-]{36}$")],
                              svc: Concierge, admin: Admin = None) -> dict[str, bool]:
        try:
            await svc.restore(slug, version_id, admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True}

    @app.put("/businesses/{slug}/layout", dependencies=protected)
    async def set_layout(slug: Slug, body: LayoutRequest, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        try:
            result = await svc.set_layout(
                slug, body.archetype, body.accent_color, [s.model_dump(mode="json") for s in body.sections], admin,
                composition=body.composition if "composition" in body.model_fields_set else UNSET,
            )
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated}

    @app.put("/businesses/{slug}/focal-points", dependencies=protected)
    async def set_focal_points(slug: Slug, body: FocalPointsRequest, svc: Concierge, admin: Admin = None
                               ) -> dict[str, Any]:
        try:
            result, kept = await svc.set_focal_points(
                slug, {u: p.model_dump(mode="json") for u, p in body.focal_points.items()}, admin
            )
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated, "kept": kept}

    audit_slots: dict[str, float] = {}  # slug -> instant (monotonic) du dernier audit accepté

    @app.post("/businesses/{slug}/old-site-audit", dependencies=protected)
    async def old_site_audit(slug: Slug, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        """Comparateur ancien site / démo : mesures PageSpeed à la demande, rien n'est stocké (audit_score intact)."""
        try:
            raw_config, old_url, hunt_score = await svc.old_site_context(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        if old_url is not None and urlsplit(old_url).scheme not in ("http", "https"):
            raise HTTPException(422, "L'adresse de l'ancien site doit commencer par http:// ou https://.")
        try:
            config = SiteConfig.model_validate(raw_config)
        except ValidationError as exc:
            raise HTTPException(409, "Le site enregistré n'est pas valide : comparaison impossible.") from exc

        settings = get_settings()
        api_key = settings.pagespeed_api_key.get_secret_value() if settings.pagespeed_api_key else ""
        if old_url is not None and not api_key:
            raise HTTPException(503, "Clé PageSpeed manquante (VITRO_PAGESPEED_API_KEY).")

        demo_url = settings.demo_url(slug)
        measurable = is_public_host(urlsplit(demo_url).hostname or "")
        measure_demo_too = measurable and bool(api_key)
        if not measure_demo_too:
            measurable = False  # pas de clé : la démo ne peut pas être mesurée, ne pas laisser croire le contraire
        calls_google = old_url is not None or measure_demo_too
        if calls_google:
            now = time.monotonic()
            last = audit_slots.get(slug)
            if last is not None and now - last < AUDIT_COOLDOWN_SECONDS:
                wait = int(AUDIT_COOLDOWN_SECONDS - (now - last)) + 1
                raise HTTPException(429, {"message": "Mesure déjà faite récemment.", "retryAfterSeconds": wait})
            audit_slots[slug] = now

        measured_at = datetime.now(UTC)  # date annoncée dans le texte : celle du lancement de la mesure
        old_audit: pagespeed.MobileAudit | None = None
        demo_score: int | None = None
        if calls_google:
            async def measure_demo(client: httpx.AsyncClient) -> int | None:
                if not measure_demo_too:
                    return None
                try:
                    audit = await pagespeed.mobile_audit(client, demo_url, api_key)
                    # Démo injoignable (pas encore en ligne) : « non mesurée », jamais un faux 0/100.
                    return None if audit.unreachable else audit.score
                except (pagespeed.PageSpeedError, ValidationError, httpx.HTTPError):
                    logger.warning("Comparateur : mesure de la démo impossible (%s)", slug)
                    return None

            async def measure_old(client: httpx.AsyncClient) -> pagespeed.MobileAudit | None:
                return None if old_url is None else await pagespeed.mobile_audit(client, old_url, api_key)

            done = False
            try:
                # Borne totale sous le délai du QG (100 s) : au-delà, 502 et créneau libéré.
                async with asyncio.timeout(AUDIT_TIMEOUT_SECONDS), httpx.AsyncClient() as client:
                    old_audit, demo_score = await asyncio.gather(measure_old(client), measure_demo(client))
                done = True
            except (pagespeed.PageSpeedError, ValidationError, httpx.HTTPError, TimeoutError) as exc:
                logger.warning("Comparateur : PageSpeed en échec pour %s (%s)", slug, type(exc).__name__)
                raise HTTPException(502, "PageSpeed ne répond pas : réessayez dans quelques minutes.") from exc
            finally:
                if not done:
                    audit_slots.pop(slug, None)  # échec ou annulation : le créneau est libéré

        comparison = build_comparison(old_audit, hunt_score, demo_facts(config), demo_score, measured_at)
        logger.info("Comparateur : audit de %s (admin=%s, ancien site=%s)", slug, admin, old_url is not None)
        return {
            "measuredAt": measured_at.isoformat().replace("+00:00", "Z"),
            "huntScore": hunt_score,
            "oldSite": None if old_audit is None or old_url is None else {
                "url": old_url, "score": old_audit.score, "unreachable": old_audit.unreachable,
                "screenshot": old_audit.screenshot, "lcpSeconds": old_audit.lcp_seconds,
                "pageWeightKb": old_audit.page_weight_kb, "mobileViewport": old_audit.mobile_viewport,
                "https": not (old_audit.final_url or old_url).lower().startswith("http://"),
            },
            "demo": {"url": demo_url, "measurable": measurable, "score": demo_score},
            "findings": [f.model_dump(mode="json") for f in comparison.findings],
            "shareText": comparison.share_text,
        }

    @app.put("/businesses/{slug}/flash-banner", dependencies=protected)
    async def set_flash_banner(slug: Slug, body: FlashBannerRequest, svc: Concierge, admin: Admin = None
                               ) -> dict[str, Any]:
        try:
            result = await svc.set_flash_banner(
                slug, body.banner.model_dump(mode="json", by_alias=True) if body.banner else None, admin
            )
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated}

    @app.put("/businesses/{slug}/faq", dependencies=protected)
    async def set_faq(slug: Slug, body: FaqRequest, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        try:
            result = await svc.set_faq(slug, [item.model_dump(mode="json") for item in body.items], admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated}

    @app.put("/businesses/{slug}/reviews", dependencies=protected)
    async def set_featured_reviews(slug: Slug, body: FeaturedReviewsBody, svc: Concierge, admin: Admin = None
                                   ) -> dict[str, Any]:
        try:
            result = await svc.set_featured_reviews(slug, [(r.id, r.text) for r in body.reviews], admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated}

    @app.put("/businesses/{slug}/quote-request", dependencies=protected)
    async def set_quote_request(slug: Slug, body: QuoteRequestBody, svc: Concierge, admin: Admin = None
                                ) -> dict[str, Any]:
        try:
            result = await svc.set_quote_request(slug, body.enabled, body.services, admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "versionId": result.version_id, "revalidated": result.revalidated}

    @app.get("/businesses/{slug}/modules", dependencies=protected)
    async def list_modules(slug: Slug, svc: Concierge) -> dict[str, Any]:
        try:
            modules = await svc.list_modules(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"modules": [m.model_dump(mode="json") for m in modules]}

    @app.put("/businesses/{slug}/modules/{key}", dependencies=protected)
    async def set_module(slug: Slug, key: ModuleKeyPath, body: ModuleChange, svc: Concierge, admin: Admin = None
                         ) -> dict[str, Any]:
        """Réservé au QG (même auth que les autres routes) ; le Concierge ne passe jamais par ici."""
        try:
            module, result = await svc.set_module(slug, key, body, admin)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"ok": True, "module": module.model_dump(mode="json"), "versionId": result.version_id,
                "revalidated": result.revalidated}

    @app.get("/businesses/{slug}/reviews-poster.svg", dependencies=protected)
    async def reviews_poster(slug: Slug, svc: Concierge) -> Response:
        """QR code seul (SVG) vers la page /avis publique du commerce ; l'URL est construite par le serveur."""
        try:
            url = await svc.reviews_poster_url(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return Response(content=reviews_qr_svg(url), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                 "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})

    @app.get("/businesses/{slug}/faq/suggestion", dependencies=protected)
    async def faq_suggestion(slug: Slug, svc: Concierge) -> dict[str, Any]:
        try:
            items = await svc.faq_suggestion(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        return {"items": items}

    @app.post("/businesses/{slug}/photos", dependencies=protected)
    async def add_photo(slug: Slug, request: Request, job_store: Store, svc: Concierge, admin: Admin = None
                        ) -> dict[str, Any]:
        # Corps lu à la main : on refuse AVANT de le valider/décoder s'il dépasse la taille permise.
        raw_body = await read_bounded_body(request, MAX_PHOTO_REQUEST_BYTES, "Image trop volumineuse (8 Mo maximum).")
        try:
            upload = PhotoUpload.model_validate_json(raw_body)
        except ValidationError as exc:
            problems = "; ".join(f"{'.'.join(str(p) for p in e['loc'])} : {e['msg']}" for e in exc.errors()[:5])
            raise HTTPException(422, f"Requête invalide : {problems}") from exc
        prepared_box: list[Any] = []

        async def prepare() -> None:
            prepared_box.append(await svc.prepare(slug, need_site=False))

        try:
            job = await run_reserved(job_store, params={"slug": slug, "photo": upload.filename[:100]}, admin=admin,
                                     estimate=EST_COST_PER_PHOTO, prepare=prepare)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        try:
            photo, usage = await svc.add_photo(prepared_box[0], upload.filename, upload.content_type,
                                               upload.data_base64)
        except asyncio.CancelledError:
            await settle(job_store, job, RuntimeError("Requête annulée."), None)
            raise
        except ConciergeError as exc:
            await settle(job_store, job, exc, exc.usage.cost_usd if exc.usage else 0.0)
            raise HTTPException(exc.status_code, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            logger.exception("Ajout de photo pour %s en échec", slug)
            await settle(job_store, job, exc, None)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Erreur interne") from exc
        await settle(job_store, job, None, usage.cost_usd if usage else 0.0)
        return {"photo": {"url": photo.url, "alt": photo.alt, "kind": photo.kind, "width": photo.width,
                          "height": photo.height}}

    # ------------------------------------------------------------------ Lien de gestion du commerçant
    async def get_merchant_store() -> MerchantLinkStore:
        if merchant_store is not None:
            return merchant_store
        if store is not None:  # tests : jamais d'accès à la vraie base
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Liens de gestion indisponibles.")
        from core.database import get_supabase
        from core.merchant_links import SupabaseMerchantLinkStore

        return SupabaseMerchantLinkStore(await get_supabase())

    @app.post("/businesses/{slug}/merchant-link", status_code=status.HTTP_201_CREATED, dependencies=protected)
    async def create_merchant_link(slug: Slug, admin: Admin = None) -> dict[str, str]:
        links = await get_merchant_store()
        business = await links.get_business(slug)
        if business is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Commerce « {slug} » introuvable.")
        if business["status"] not in MERCHANT_STATUSES:
            raise HTTPException(status.HTTP_409_CONFLICT, "Lien réservé aux essais et clients.")
        token, expires = await links.create(business["id"], admin)  # révoque d'abord les liens actifs
        # Le jeton n'apparaît QUE dans cette réponse (jamais journalisé).
        return {"url": f"{get_settings().demo_url(slug)}/gerer?token={token}", "expiresAt": expires.isoformat()}

    @app.get("/businesses/{slug}/merchant-link", dependencies=protected)
    async def get_merchant_link(slug: Slug) -> dict[str, Any]:
        links = await get_merchant_store()
        business = await links.get_business(slug)
        if business is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Commerce « {slug} » introuvable.")
        current = await links.status(business["id"])
        return {
            "active": current is not None,
            "createdAt": current.created_at.isoformat() if current else None,
            "expiresAt": current.expires_at.isoformat() if current else None,
            "lastUsedAt": current.last_used_at.isoformat() if current and current.last_used_at else None,
        }

    @app.delete("/businesses/{slug}/merchant-link", dependencies=protected)
    async def revoke_merchant_link(slug: Slug) -> dict[str, bool]:
        links = await get_merchant_store()
        business = await links.get_business(slug)
        if business is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Commerce « {slug} » introuvable.")
        await links.revoke_all(business["id"])
        return {"ok": True}

    def require_merchant_service(authorization: Annotated[str | None, Header()] = None) -> None:
        """Secret du site-template : n'ouvre QUE ``/merchant/*`` (et le secret du QG n'y donne pas accès)."""
        secret = get_settings().merchant_api_secret
        if secret is None or len(secret.get_secret_value()) < 32:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Espace de gestion indisponible.")
        expected = f"Bearer {secret.get_secret_value()}".encode()
        if not hmac.compare_digest((authorization or "").encode(), expected):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Non autorisé")

    merchant_service = [Depends(require_merchant_service)]
    merchant_last_action: dict[str, float] = {}

    async def verify_merchant(slug: str, token: str | None) -> MerchantContext:
        """Jeton vérifié AVANT toute lecture du corps. Tous les refus donnent la même réponse 401."""
        if token is None or not is_valid_token_format(token):  # format invalide : aucune requête en base
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Lien invalide ou expiré.")
        try:
            return await (await get_merchant_store()).verify(slug, token)
        except MerchantAuthError as exc:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(exc)) from None
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001 - jamais de trace ni de jeton dans le journal
            logger.warning("Vérification du lien de gestion en échec (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Espace de gestion indisponible.") from None

    def merchant_cooldown(slug: str) -> None:
        """1 action toutes les 5 s par commerce (mémoire du processus, un seul worker)."""
        now = time.monotonic()
        last = merchant_last_action.get(slug)
        if last is not None and now - last < MERCHANT_COOLDOWN_SECONDS:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez quelques secondes.")
        merchant_last_action[slug] = now

    async def notify_founder(name: str, body: str, business_id: str) -> None:
        """Web Push au fondateur ; jamais bloquant, rien si le push n'est pas configuré."""
        if push_store is None and store is not None:  # tests : jamais d'accès à la vraie base
            return
        try:
            from integrations.webpush import PushPayload, broadcast, push_available

            if not push_available():
                return
            await broadcast(await get_push_store(), PushPayload(
                title=name[:120] or "Commerçant", body=body[:300], url=f"/commerces/{business_id}"))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Notification du commerçant non envoyée (%s)", type(exc).__name__)

    async def photos_left_today(job_store: JobStore, slug: str) -> int:
        used = await job_store.count_merchant_photos(slug, start_of_day_paris())
        return max(0, MERCHANT_PHOTOS_PER_DAY - used)

    def active_closure(banner: dict[str, Any] | None) -> dict[str, str] | None:
        from core.layout import paris_today

        if not banner or banner.get("kind") != "closure":
            return None
        ends_on, text = banner.get("endsOn"), banner.get("text")
        if not isinstance(ends_on, str) or not isinstance(text, str) or ends_on < paris_today().isoformat():
            return None
        return {"text": text, "endsOn": ends_on}

    @app.post("/merchant/{slug}/session", dependencies=merchant_service)
    async def merchant_session(slug: Slug, job_store: Store, token: MerchantToken = None) -> dict[str, Any]:
        ctx = await verify_merchant(slug, token)
        try:
            state = await (await get_merchant_store()).site_state(ctx.business_id)
            left = await photos_left_today(job_store, slug)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Session commerçant : lecture en échec (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Espace de gestion indisponible.") from None
        if state.uploads >= MERCHANT_LIBRARY_MAX:
            left = 0
        return {"name": ctx.name, "status": ctx.status, "expiresAt": ctx.expires_at.isoformat(),
                "banner": active_closure(state.banner), "bannerSupported": state.banner_supported,
                "photosLeftToday": left}

    @app.put("/merchant/{slug}/banner", dependencies=merchant_service)
    async def merchant_banner(slug: Slug, request: Request, svc: Concierge, token: MerchantToken = None
                              ) -> dict[str, bool]:
        ctx = await verify_merchant(slug, token)
        merchant_cooldown(slug)
        raw = await read_bounded_body(request, MAX_MERCHANT_BANNER_BYTES, "Requête trop volumineuse.")
        try:
            body = MerchantBannerRequest.model_validate_json(raw)
        except ValidationError as exc:
            raise HTTPException(422, validation_message(exc)) from None
        from core.layout import paris_today

        try:
            state = await (await get_merchant_store()).site_state(ctx.business_id)
            if not state.banner_supported:
                raise HTTPException(status.HTTP_409_CONFLICT, "Bandeau indisponible sur ce site.")
            if body.banner is None:
                # Retrait : seulement un bandeau de fermeture (jamais un bandeau info/urgent posé par le fondateur).
                current = state.banner
                if not current or current.get("kind") != "closure":
                    raise HTTPException(status.HTTP_409_CONFLICT, "Aucun bandeau de fermeture à retirer.")
                await svc.set_flash_banner(slug, None, "commerçant (lien)")
                note = "Bandeau de fermeture retiré"
            else:
                # Choix produit : une fermeture est prioritaire. Elle remplace tout bandeau en place, y compris un
                # bandeau info/urgent du fondateur (un seul bandeau par site) ; le fondateur en est notifié.
                await svc.set_flash_banner(slug, {
                    "text": body.banner.text, "kind": "closure", "startsOn": paris_today().isoformat(),
                    "endsOn": body.banner.ends_on,
                }, "commerçant (lien)")
                day = datetime.strptime(body.banner.ends_on, "%Y-%m-%d")
                note = f"Bandeau de fermeture posé jusqu'au {day:%d/%m}"
        except HTTPException:
            raise
        except ConciergeError as exc:
            logger.warning("Bandeau commerçant refusé pour %s (%s)", slug, exc.status_code)
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT if exc.status_code < 500 else 503,
                                "Impossible de publier le bandeau pour le moment.") from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Bandeau commerçant en échec pour %s (%s)", slug, type(exc).__name__)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Une erreur est survenue.") from None
        await notify_founder(ctx.name, note, ctx.business_id)
        return {"ok": True}

    @app.post("/merchant/{slug}/photo", dependencies=merchant_service)
    async def merchant_photo(slug: Slug, request: Request, job_store: Store, svc: Concierge,
                             token: MerchantToken = None) -> dict[str, Any]:
        ctx = await verify_merchant(slug, token)
        merchant_cooldown(slug)
        raw = await read_bounded_body(request, MAX_PHOTO_REQUEST_BYTES, "Image trop volumineuse (8 Mo maximum).")
        try:
            upload = PhotoUpload.model_validate_json(raw)
        except ValidationError:
            raise HTTPException(422, "Photo invalide : formats acceptés JPEG, PNG ou WebP.") from None
        prepared_box: list[Any] = []

        async def prepare() -> None:
            # Sous le verrou de lancement : le quota ne peut pas être dépassé par deux envois simultanés.
            if await photos_left_today(job_store, slug) <= 0:
                raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                                    f"Limite de {MERCHANT_PHOTOS_PER_DAY} photos par jour atteinte.")
            if (await (await get_merchant_store()).site_state(ctx.business_id)).uploads >= MERCHANT_LIBRARY_MAX:
                raise HTTPException(status.HTTP_409_CONFLICT, "Bibliothèque de photos pleine.")
            prepared_box.append(await svc.prepare(slug, need_site=False))

        try:
            job = await run_reserved(
                job_store, params={"slug": slug, "photo": upload.filename[:100], "source": "merchant"}, admin=None,
                estimate=EST_COST_PER_PHOTO, prepare=prepare)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_429_TOO_MANY_REQUESTS and "Budget" in str(exc.detail):
                # Budget du jour : montants jamais exposés au commerçant.
                raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                                    "Envoi indisponible pour le moment, réessayez plus tard.") from None
            raise
        except ConciergeError as exc:
            logger.warning("Photo commerçant refusée pour %s (%s)", slug, exc.status_code)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                                "Envoi indisponible pour le moment, réessayez plus tard.") from None
        try:
            _photo, usage = await svc.add_photo(prepared_box[0], upload.filename, upload.content_type,
                                                upload.data_base64)
        except asyncio.CancelledError:
            await settle(job_store, job, RuntimeError("Requête annulée."), None)
            raise
        except ConciergeError as exc:
            await settle(job_store, job, exc, exc.usage.cost_usd if exc.usage else 0.0)
            raise HTTPException(422 if exc.status_code < 500 else 503,
                                "Cette photo n'a pas pu être traitée. Essayez une autre image.") from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Photo commerçant en échec pour %s (%s)", slug, type(exc).__name__)
            await settle(job_store, job, exc, None)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Une erreur est survenue.") from None
        await settle(job_store, job, None, usage.cost_usd if usage else 0.0)
        await notify_founder(ctx.name, "Nouvelle photo envoyée par le commerçant (à placer depuis le QG)",
                             ctx.business_id)
        return {"ok": True, "photosLeftToday": await photos_left_today(job_store, slug)}

    # ------------------------------------------------------------------ Export .zip « Zéro Otage »
    merchant_last_export: dict[str, float] = {}

    async def get_export_source() -> ExportSource:
        if export_source is not None:
            return export_source
        if store is not None:  # tests : jamais d'accès à la vraie base
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Export indisponible pour le moment.")
        from core.database import get_supabase
        from core.site_export import SupabaseExportSource

        return SupabaseExportSource(await get_supabase())

    def zip_response(content: bytes, slug: str) -> Response:
        name = export_filename(slug, datetime.now(UTC))
        return Response(content=content, media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})

    @app.get("/businesses/{slug}/export.zip", dependencies=protected)
    async def export_site_zip(slug: Slug) -> Response:
        source = await get_export_source()
        try:
            business = await source.get_business(slug)
            quotes = await source.list_quotes(business["id"]) if business else None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Export QG : lecture en échec (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Export indisponible pour le moment.") from None
        if business is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Commerce « {slug} » introuvable.")
        if EXPORT_LOCK.locked():
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Un export est déjà en cours, réessayez dans un instant.")
        try:
            async with EXPORT_LOCK:
                content = await build_site_zip(business=business, site_config=business.get("site_config"),
                                               fetch_photo=source.fetch_photo, quotes=quotes, now=datetime.now(UTC))
        except SiteExportError as exc:
            raise HTTPException(exc.status_code, exc.message) from None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Export QG en échec (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Export indisponible pour le moment.") from None
        return zip_response(content, business["slug"])

    @app.post("/merchant/{slug}/export", dependencies=merchant_service)
    async def merchant_export(slug: Slug, token: MerchantToken = None) -> Response:
        await verify_merchant(slug, token)
        now = time.monotonic()
        last = merchant_last_export.get(slug)
        if last is not None and now - last < MERCHANT_EXPORT_COOLDOWN_SECONDS:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez une minute avant un nouvel export.")
        if EXPORT_LOCK.locked():
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Patientez une minute avant un nouvel export.")
        merchant_last_export[slug] = now
        try:
            source = await get_export_source()
            business = await source.get_business(slug)
            if business is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Export indisponible pour le moment.")
            async with EXPORT_LOCK:
                content = await build_site_zip(business=business, site_config=business.get("site_config"),
                                               fetch_photo=source.fetch_photo, quotes=None, now=datetime.now(UTC))
        except HTTPException:
            merchant_last_export.pop(slug, None)  # échec : la minute d'attente n'est pas consommée
            raise
        except SiteExportError as exc:
            if exc.status_code >= 500 or "illisibles" in exc.message:
                merchant_last_export.pop(slug, None)
            raise HTTPException(exc.status_code, exc.message) from None
        except Exception as exc:  # noqa: BLE001 - jamais le slug ni le jeton dans le journal
            merchant_last_export.pop(slug, None)
            logger.warning("Export commerçant en échec (%s)", type(exc).__name__)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                                "Export indisponible pour le moment, réessayez plus tard.") from None
        return zip_response(content, business["slug"])

    @app.get("/push/public-key", dependencies=protected)
    async def push_public_key() -> dict[str, str | None]:
        settings = get_settings()
        key = (settings.vapid_public_key or "").strip()
        return {"publicKey": key if key and settings.push_enabled else None}

    @app.post("/push/subscriptions", dependencies=protected)
    async def push_subscribe(body: PushSubscriptionIn, response: Response) -> dict[str, bool]:
        created = await (await get_push_store()).upsert(body)
        response.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
        return {"ok": True}

    @app.delete("/push/subscriptions", dependencies=protected)
    async def push_unsubscribe(body: PushUnsubscribeIn) -> dict[str, bool]:
        await (await get_push_store()).delete(body.endpoint)
        return {"ok": True}

    @app.post("/push/test", dependencies=protected)
    async def push_test() -> dict[str, int]:
        from integrations.webpush import PushPayload, broadcast, push_available

        if not push_available():
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Web Push non configuré (clés VAPID)")
        sent, removed = await broadcast(
            await get_push_store(),
            PushPayload(title=f"{get_settings().brand_name} : test", body="Les notifications fonctionnent.", url="/"),
        )
        return {"sent": sent, "removed": removed}

    async def obligations_view(repo: ObligationsStore) -> ObligationsView:
        return compute(datetime.now(ZoneInfo("Europe/Paris")).date(), await repo.get_settings(), await repo.list_events())

    def obligations_json(view: ObligationsView) -> dict[str, Any]:
        return view.model_dump(mode="json", by_alias=True)

    @app.get("/obligations", dependencies=protected)
    async def get_obligations() -> dict[str, Any]:
        return obligations_json(await obligations_view(await get_obligations_store()))

    @app.put("/obligations/settings", dependencies=protected)
    async def put_obligations_settings(body: SettingsIn, admin: Admin = None) -> dict[str, Any]:
        repo = await get_obligations_store()
        await repo.save_settings(
            ObligationSettings(
                company_created_on=body.company_created_on,
                urssaf_periodicity=body.urssaf_periodicity,
                domain_renewal_on=body.domain_renewal_on,
            )
        )
        logger.info("Obligations : réglages modifiés (admin=%s)", admin)
        return obligations_json(await obligations_view(repo))

    @app.post("/obligations/done", dependencies=protected)
    async def post_obligations_done(body: DoneIn, admin: Admin = None) -> dict[str, Any]:
        repo = await get_obligations_store()
        today = datetime.now(ZoneInfo("Europe/Paris")).date()
        if body.done_on > today:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "La date de réalisation ne peut pas être dans le futur")
        if body.kind == "urssaf" and body.amount_cents is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Le chiffre d'affaires déclaré (amountCents) est obligatoire pour l'Urssaf")
        if body.kind != "urssaf" and body.amount_cents is not None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Un montant n'est accepté que pour l'Urssaf")
        settings, events = await repo.get_settings(), await repo.list_events()
        if not due_period_exists(today, settings, events, body.kind, body.period):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Cette échéance n'existe pas dans le calendrier")
        await repo.upsert_event(
            ObligationEvent(kind=body.kind, period=body.period, done_on=body.done_on, amount_cents=body.amount_cents)
        )
        logger.info("Obligations : %s %s faite (admin=%s)", body.kind, body.period, admin)
        return obligations_json(await obligations_view(repo))

    @app.delete("/obligations/done", dependencies=protected)
    async def delete_obligations_done(
        kind: Annotated[str, Query(max_length=40)], period: Annotated[str, Query(max_length=20)], admin: Admin = None
    ) -> dict[str, Any]:
        try:
            check_kind(kind)
            check_period(period)
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
        repo = await get_obligations_store()
        await repo.delete_event(kind, period)
        logger.info("Obligations : %s %s annulée (admin=%s)", kind, period, admin)
        return obligations_json(await obligations_view(repo))

    async def budget_json(job_store: JobStore) -> dict[str, Any]:
        now = datetime.now(UTC)
        spent = await job_store.spent_since(start_of_day_paris())
        spent_month = await job_store.spent_since(start_of_month_paris(now))
        budget = get_settings().daily_budget_usd
        monthly = await read_budget_settings()
        return {
            "budget_usd": budget,
            "spent_today_usd": round(spent, 4),
            "remaining_usd": round(max(budget - spent, 0), 4),
            "monthly_budget_usd": float(monthly.monthly_budget_usd),
            "spent_month_usd": round(spent_month, 4),
            "month_percent": percent_used(spent_month, monthly.monthly_budget_usd),
            "block_at_limit": monthly.block_at_limit,
            "month": month_key(now),
        }

    @app.get("/budget", dependencies=protected)
    async def get_budget(job_store: Store) -> dict[str, float]:
        """Énergie du QG : plafond du jour et dépenses depuis minuit, heure de Paris (missions + discussions)."""
        today = start_of_day_paris()
        spent = await job_store.spent_since(today)
        budget = get_settings().daily_budget_usd
        return {"budget_usd": budget, "spent_today_usd": round(spent, 4), "remaining_usd": round(max(budget - spent, 0), 4)}

    @app.get("/budget/month", dependencies=protected)
    async def get_budget_month(job_store: Store) -> dict[str, Any]:
        """Page Finances : plafond du jour + budget du mois de Paris (réglages, dépenses, pourcentage)."""
        return await budget_json(job_store)

    @app.put("/budget/settings", dependencies=protected)
    async def put_budget_settings(body: BudgetSettingsIn, job_store: Store, admin: Admin = None) -> dict[str, Any]:
        await (await get_budget_store()).save_settings(Decimal(str(body.monthly_budget_usd)), body.block_at_limit)
        logger.info("Budget : réglages modifiés (admin=%s)", admin)
        return await budget_json(job_store)

    def commitment_json(c: Commitment, now: datetime) -> dict[str, Any]:
        return {
            "id": c.id,
            "businessId": c.business_id,
            "businessName": c.business_name,
            "kind": c.kind,
            "label": COMMITMENT_LABELS[c.kind],
            "receivedAt": c.received_at.isoformat(),
            "dueAt": c.due_at.isoformat(),
            "note": c.note,
            "messageId": c.message_id,
            "doneAt": c.done_at.isoformat() if c.done_at else None,
            "createdAt": c.created_at.isoformat(),
            "overdue": is_overdue(c, now),
        }

    @app.get("/commitments", dependencies=protected)
    async def get_commitments(
        business_id: Annotated[str | None, Query(alias="businessId", pattern=UUID_PATTERN)] = None,
    ) -> dict[str, Any]:
        repo = await get_commitments_store()
        now = datetime.now(UTC)
        business_id = business_id.lower() if business_id else None
        month_count: int | None = None
        plan: str | None = None
        if business_id is not None:
            info = await repo.get_business(business_id)
            if info is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Commerce introuvable")
            plan = info.plan if info.plan in ("ESSENTIEL", "PREMIUM") else None
            local = now.astimezone(ZoneInfo("Europe/Paris"))
            start = datetime(local.year, local.month, 1, tzinfo=ZoneInfo("Europe/Paris"))
            month_count = modifications_this_month(await repo.list_modifications(business_id, start), business_id, now)
        rows = await repo.list_items(business_id, now - COMMITMENT_MAX_AGE)
        return {"items": [commitment_json(c, now) for c in rows], "monthModifications": month_count, "plan": plan}

    @app.post("/commitments", dependencies=protected, status_code=status.HTTP_201_CREATED)
    async def post_commitment(body: CommitmentIn, admin: Admin = None) -> dict[str, Any]:
        repo = await get_commitments_store()
        now = datetime.now(UTC)
        if body.business_id is None and body.kind != "DATA_BREACH":
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Un commerce est obligatoire (sauf pour une violation de données)")
        received = body.received_at or now
        if received > now + COMMITMENT_FUTURE_TOLERANCE:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "La date de réception ne peut pas être dans le futur")
        if received < now - COMMITMENT_MAX_AGE:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "La date de réception ne peut pas remonter à plus de 30 jours")
        business_id = body.business_id.lower() if body.business_id else None
        message_id = body.message_id.lower() if body.message_id else None
        if business_id is not None and await repo.get_business(business_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Commerce introuvable")
        if message_id is not None:
            message = await repo.get_message(message_id)
            if business_id is None or message is None or message.business_id != business_id or message.direction != "INBOUND":
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, "Le message doit être un message entrant de ce commerce"
                )
        created = await repo.create(
            Commitment(
                id="", business_id=business_id, kind=body.kind, received_at=received,
                due_at=compute_due_at(body.kind, received), note=body.note, message_id=message_id, created_at=now,
            )
        )
        logger.info("Engagements : %s créé %s (admin=%s)", body.kind, created.id, admin)
        return commitment_json(created, now)

    @app.post("/commitments/{commitment_id}/done", dependencies=protected)
    async def post_commitment_done(
        commitment_id: Annotated[str, Path(pattern=UUID_PATTERN)], admin: Admin = None
    ) -> dict[str, Any]:
        repo = await get_commitments_store()
        commitment_id = commitment_id.lower()
        existing = await repo.get(commitment_id)
        if existing is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Engagement introuvable")
        now = datetime.now(UTC)
        if existing.done_at is not None or not await repo.mark_done(commitment_id, max(now, existing.received_at)):
            raise HTTPException(status.HTTP_409_CONFLICT, "Engagement déjà traité")
        logger.info("Engagements : %s traité (admin=%s)", commitment_id, admin)
        done = await repo.get(commitment_id)
        return commitment_json(done if done is not None else existing, now)

    @app.delete("/commitments/{commitment_id}", dependencies=protected, status_code=status.HTTP_204_NO_CONTENT)
    async def delete_commitment(commitment_id: Annotated[str, Path(pattern=UUID_PATTERN)], admin: Admin = None) -> Response:
        repo = await get_commitments_store()
        commitment_id = commitment_id.lower()
        existing = await repo.get(commitment_id)
        if existing is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Engagement introuvable")
        if existing.kind not in CANCELLABLE_KINDS:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Une violation de données ou une demande de droits se conserve : marquez-la traitée avec une note",
            )
        now = datetime.now(UTC)
        refusal = "Suppression impossible : engagement traité ou saisi il y a plus de 24 h"
        if existing.done_at is not None or existing.created_at <= now - COMMITMENT_DELETE_WINDOW:
            raise HTTPException(status.HTTP_409_CONFLICT, refusal)
        if not await repo.delete(commitment_id, now - COMMITMENT_DELETE_WINDOW):
            raise HTTPException(status.HTTP_409_CONFLICT, refusal)
        logger.info("Engagements : %s supprimé (admin=%s)", commitment_id, admin)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    domain_cache: dict[str, tuple[float, dict[str, Any]]] = {}
    DOMAIN_CACHE_SECONDS = 5 * 60

    @app.get("/domains/inspect", dependencies=protected)
    async def domains_inspect(
        domain: Annotated[str, Query(max_length=300)], fresh: Annotated[int, Query(ge=0, le=1)] = 0
    ) -> dict[str, Any]:
        """Diagnostic DNS d'un domaine client (cache 5 min par apex, contourné par fresh=1)."""
        try:
            apex = normalize_domain(domain)
        except InvalidDomainError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
        target = get_settings().custom_domain_cname_target
        key = f"{apex}|{target}"
        hit = domain_cache.get(key)
        if hit is not None and not fresh and time.monotonic() - hit[0] < DOMAIN_CACHE_SECONDS:
            return hit[1]
        try:
            result = await inspect_domain(apex, target)
        except DnsLookupError as exc:
            logger.warning("Inspection DNS en échec : %s", exc)
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY, "La vérification DNS est momentanément indisponible : réessayez dans un instant."
            ) from exc
        if len(domain_cache) > 200:
            domain_cache.clear()
        domain_cache[key] = (time.monotonic(), result)
        return result

    domain_slots: dict[str, float] = {}  # slug -> instant (monotonic) de la dernière confirmation acceptée
    DOMAIN_CONFIRM_COOLDOWN_SECONDS = 30.0
    CONFIRMABLE_STATUSES = ("TRIAL", "ACTIVE", "PAST_DUE")

    @app.post("/businesses/{slug}/domain/confirm", dependencies=protected)
    async def confirm_domain(slug: Slug, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        """Confirme le branchement (DNS + HTTPS vérifiés) : active la redirection 301 de la démo vers le domaine."""
        try:
            business = await svc.domain_business(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        domain = business.get("custom_domain")
        if not domain:
            raise HTTPException(status.HTTP_409_CONFLICT, "Aucun domaine enregistré")
        if business.get("status") not in CONFIRMABLE_STATUSES:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "La redirection n'est possible que pour un essai ou un client (TRIAL, ACTIVE, PAST_DUE)."
            )
        try:
            apex = normalize_domain(domain)
        except InvalidDomainError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, f"Domaine enregistré invalide : {exc}") from exc
        if domain != f"www.{apex}":  # le DNS vérifié est celui de www.<apex> : on ne redirige que vers cette forme
            raise HTTPException(status.HTTP_409_CONFLICT, "Domaine enregistré invalide : enregistrez-le à nouveau.")

        now = time.monotonic()
        last = domain_slots.get(slug)
        if last is not None and now - last < DOMAIN_CONFIRM_COOLDOWN_SECONDS:
            wait = int(DOMAIN_CONFIRM_COOLDOWN_SECONDS - (now - last)) + 1
            raise HTTPException(429, {"message": "Vérification déjà faite à l'instant.", "retryAfterSeconds": wait})
        domain_slots[slug] = now
        keep_slot = False
        try:
            target = get_settings().custom_domain_cname_target
            try:
                result = await inspect_domain(apex, target)
            except DnsLookupError as exc:
                logger.warning("Confirmation du domaine : inspection DNS en échec : %s", exc)
                raise HTTPException(
                    status.HTTP_502_BAD_GATEWAY,
                    "La vérification DNS est momentanément indisponible : réessayez dans un instant.",
                ) from exc
            if len(domain_cache) > 200:
                domain_cache.clear()
            domain_cache[f"{apex}|{target}"] = (time.monotonic(), result)
            if result.get("status") != "CONNECTED":
                keep_slot = True
                raise HTTPException(status.HTTP_409_CONFLICT, "Le domaine n'est pas encore branché")
            keep_slot = True  # le domaine du client est sollicité : pas de martelage
            reason = await check_https(domain)
            if reason is not None:
                raise HTTPException(
                    status.HTTP_409_CONFLICT, f"Le site ne répond pas encore en HTTPS sur {domain} ({reason})."
                )
            confirmed_at = datetime.now(UTC)
            if not await svc.store_domain_confirmation(business, domain, confirmed_at.isoformat()):
                raise HTTPException(status.HTTP_409_CONFLICT, "Le domaine a changé entre-temps : relancez la confirmation.")
        except BaseException:
            if not keep_slot:
                domain_slots.pop(slug, None)  # exception avant tout appel au domaine client : créneau libéré
            raise
        revalidated = await svc.revalidate_domain(slug, domain)
        logger.info("Domaine confirmé pour %s (admin=%s, revalidé=%s)", slug, admin, revalidated)
        return {"customDomain": domain, "confirmedAt": confirmed_at.isoformat().replace("+00:00", "Z"),
                "revalidated": revalidated}

    @app.delete("/businesses/{slug}/domain/confirm", dependencies=protected)
    async def unconfirm_domain(slug: Slug, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        try:
            business = await svc.domain_business(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        domain = business.get("custom_domain")
        if domain:  # sans domaine : rien à retirer (CHECK en base), idempotent
            await svc.store_domain_confirmation(business, domain, None)
        revalidated = await svc.revalidate_domain(slug, domain)
        logger.info("Redirection de domaine retirée pour %s (admin=%s)", slug, admin)
        return {"confirmedAt": None, "revalidated": revalidated}

    def certificate_domain(business: dict[str, Any]) -> str:
        """Domaine enregistré du commerce, toujours ``www.<domaine>`` ; 409 sinon."""
        domain = business.get("custom_domain")
        if not domain:
            raise HTTPException(status.HTTP_409_CONFLICT, "Aucun domaine enregistré")
        try:
            apex = normalize_domain(domain)
        except InvalidDomainError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, f"Domaine enregistré invalide : {exc}") from exc
        if domain != f"www.{apex}":
            raise HTTPException(status.HTTP_409_CONFLICT, "Domaine enregistré invalide : enregistrez-le à nouveau.")
        return str(domain)

    def cloudflare_unavailable(exc: CloudflareError) -> HTTPException:
        logger.warning("Cloudflare (certificats) en échec : HTTP %s", exc.status_code or "réseau")
        if exc.status_code is not None and 400 <= exc.status_code < 500 and exc.status_code != 429:
            return HTTPException(
                status.HTTP_502_BAD_GATEWAY,
                f"Cloudflare refuse la demande (HTTP {exc.status_code}) : vérifier le jeton, la zone ou le quota "
                "de noms personnalisés dans Cloudflare.",
            )
        return HTTPException(
            status.HTTP_502_BAD_GATEWAY, "Cloudflare ne répond pas pour l'instant : réessayez dans un instant."
        )

    @app.get("/businesses/{slug}/domain/certificate", dependencies=protected)
    async def domain_certificate(slug: Slug, svc: Concierge) -> dict[str, Any]:
        """État du certificat HTTPS du domaine du commerce chez Cloudflare (lecture seule)."""
        try:
            business = await svc.domain_business(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        domain = certificate_domain(business)
        async with httpx.AsyncClient() as http:
            saas = saas_client(http)
            if saas is None:
                return {"domain": domain, **certificate_view(None, enabled=False)}
            try:
                found = await saas.find(domain)
            except CloudflareError as exc:
                raise cloudflare_unavailable(exc) from exc
        return {"domain": domain, **certificate_view(found)}

    @app.post("/businesses/{slug}/domain/certificate", dependencies=protected)
    async def ensure_domain_certificate(slug: Slug, svc: Concierge, admin: Admin = None) -> dict[str, Any]:
        """Déclare le domaine du commerce à Cloudflare (certificat émis dès que son CNAME pointe vers nous). Idempotent."""
        try:
            business = await svc.domain_business(slug)
        except ConciergeError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        domain = certificate_domain(business)
        if business.get("status") not in CONFIRMABLE_STATUSES:
            raise HTTPException(status.HTTP_409_CONFLICT, "Le certificat se crée seulement pour un essai ou un client.")
        async with httpx.AsyncClient() as http:
            saas = saas_client(http)
            if saas is None:
                raise HTTPException(
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                    "Certificats automatiques non configurés (VITRO_CLOUDFLARE_API_TOKEN et VITRO_CLOUDFLARE_ZONE_ID).",
                )
            try:
                found = await saas.ensure(domain)
            except CloudflareError as exc:
                raise cloudflare_unavailable(exc) from exc
        logger.info("Certificat demandé pour %s (admin=%s)", slug, admin)
        return {"domain": domain, **certificate_view(found)}

    @app.delete("/domains/certificate", dependencies=protected)
    async def remove_domain_certificate(
        hostname: Annotated[str, Query(max_length=300)], admin: Admin = None
    ) -> dict[str, Any]:
        """Retire un ancien domaine de Cloudflare (domaine changé ou retiré). Refusé s'il est encore utilisé."""
        try:
            apex = normalize_domain(hostname)
        except InvalidDomainError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
        domain = f"www.{apex}"
        if hostname.strip().lower() != domain:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nom attendu : www.<domaine>")
        from core.database import get_supabase

        if domain in await domains_in_use(await get_supabase()):
            raise HTTPException(status.HTTP_409_CONFLICT, "Ce domaine est encore utilisé par un commerce.")
        async with httpx.AsyncClient() as http:
            saas = saas_client(http)
            if saas is None:
                return {"removed": False, "enabled": False}
            try:
                removed = await saas.remove(domain)
            except CloudflareError as exc:
                raise cloudflare_unavailable(exc) from exc
        logger.info("Certificat retiré (admin=%s, supprimé=%s)", admin, removed)
        return {"removed": removed, "enabled": True}

    rgpd_cache: dict[str, tuple[float, dict[str, int]]] = {}
    RGPD_CACHE_SECONDS = 30 * 60

    @app.get("/rgpd/purgeable", dependencies=protected)
    async def rgpd_purgeable() -> dict[str, int]:
        """Prospects inactifs (``count``) et demandes de devis (``expiredQuotes``) de plus de 12 mois, purgeables (lecture seule ; la purge se lance en CLI)."""
        # Cache 30 min (le comptage parcourt plusieurs tables). Non invalidé après une purge --apply : la CLI est
        # un autre processus ; au pire le QG affiche un compte périmé au plus 30 min.
        cached = rgpd_cache.get("v")
        if cached is not None and time.monotonic() - cached[0] < RGPD_CACHE_SECONDS:
            return dict(cached[1])
        try:
            count = await purge_prospects.count_purgeable()
            result = {"count": count, "expiredQuotes": await purge_prospects.count_expired_quotes()}
            rgpd_cache["v"] = (time.monotonic(), result)
            return dict(result)
        except Exception as exc:  # noqa: BLE001 — base illisible : 503 plutôt qu'un 500 opaque
            logger.warning("Comptage RGPD impossible : %s", exc)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Comptage indisponible") from exc

    @app.get("/jobs", dependencies=protected)
    async def list_jobs(job_store: Store, limit: Annotated[int, Query(ge=1, le=100)] = 20) -> JobsOut:
        return JobsOut(jobs=await job_store.list_recent(limit))

    @app.get("/jobs/{job_id}", dependencies=protected)
    async def get_job(job_id: Annotated[str, Path(pattern=r"^[0-9a-f-]{36}$")], job_store: Store) -> JobOut:
        job = await job_store.get(job_id)
        if job is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Mission introuvable")
        return JobOut(job=job)

    return app


logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
app = create_app()
