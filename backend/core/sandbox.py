"""Étape 75 : bac à sable des consignes d'agent.

Rejoue le travail d'un agent deux fois sur un vrai commerce (consignes actuelles / consignes d'essai) en
réutilisant les fonctions de production, SANS AUCUNE ÉCRITURE : ce module ne lit que (fiche de l'agent, commerce,
mémoire client) et n'a aucun accès en écriture. Ni la consigne d'essai ni la demande ne sont loguées ni reprises
dans une erreur.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from pydantic import ValidationError
from supabase import AsyncClient

from agents.concierge import ConciergeError, propose_edit
from agents.copywriter import CopywriterError, check_required_facts, find_cliches, generate_site_config
from agents.outreach import (
    OutreachError,
    Prospect,
    compose_message,
    draft_body_with_warnings,
    message_parts,
    pick_angle,
)
from core.agents import AgentProfile
from core.config import get_settings
from core.llm import LlmClient, LlmError, LlmUsage
from core.sms import septets, to_gsm7
from schemas.raw_business import RawBusiness

logger = logging.getLogger("vitro.sandbox")

SandboxAgent = Literal["OUTREACH", "COPYWRITER", "CONCIERGE"]
SANDBOX_AGENTS: tuple[str, ...] = ("OUTREACH", "COPYWRITER", "CONCIERGE")
MIN_REQUEST_CHARS = 3
MAX_REQUEST_CHARS = 2000
MAX_INSTRUCTIONS_CHARS = 4000  # miroir de MAX_INSTRUCTIONS_LENGTH (dashboard/src/lib/agents.ts)

ERROR_UNAVAILABLE = "Le service IA est indisponible, réessayez."
ERROR_REJECTED = "Résultat non conforme aux règles du code (réessayez ou ajustez la consigne)."


class SandboxError(RuntimeError):
    """Erreur métier affichable (``status_code`` HTTP). Jamais de saisie dans le message."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


class SandboxRepository(Protocol):
    """Lectures seules."""

    async def get_profile(self, agent: str) -> AgentProfile: ...
    async def get_business(self, slug: str) -> dict[str, Any] | None: ...
    async def get_client_facts(self, business_id: str) -> list[dict[str, Any]]: ...


class SupabaseSandboxRepository:
    def __init__(self, db: AsyncClient) -> None:
        self._db = db

    async def get_profile(self, agent: str) -> AgentProfile:
        """Fiche d'un agent, MÊME désactivé (on corrige les consignes avant de réactiver)."""
        data = (
            await self._db.table("agents").select("name, display_name, instructions, model, enabled")
            .eq("name", agent).limit(1).execute()
        ).data
        if not data:
            raise LookupError(f"Agent {agent} introuvable : migration 002 exécutée ?")
        return AgentProfile.model_validate(data[0])

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        data = (
            await self._db.table("businesses")
            .select("id, slug, name, niche, status, phone, siret, old_website_url, audit_score, raw_data, site_config")
            .eq("slug", slug).limit(1).execute()
        ).data
        return data[0] if data else None

    async def get_client_facts(self, business_id: str) -> list[dict[str, Any]]:
        """Mémoire client ACTIVE, comme en production (40 max, récents d'abord). Erreur : pas de mémoire."""
        from agents.concierge import MAX_FACTS

        try:
            return (
                await self._db.table("client_facts").select("category, fact")
                .eq("business_id", business_id).eq("status", "ACTIVE")
                .order("created_at", desc=True).limit(MAX_FACTS).execute()
            ).data
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mémoire client illisible pour le bac à sable (continue sans) : %s", type(exc).__name__)
            return []


@dataclass(frozen=True, slots=True)
class SandboxPrepared:
    agent: str
    business: dict[str, Any]
    profile: AgentProfile
    prospect: Prospect | None = None  # OUTREACH
    raw: RawBusiness | None = None  # COPYWRITER, CONCIERGE (facultatif)
    facts: list[dict[str, Any]] | None = None  # CONCIERGE


@dataclass(frozen=True, slots=True)
class ColumnResult:
    output: dict[str, Any] | None
    error: str | None
    cost_usd: float


def _cost(usage: LlmUsage | None) -> float:
    return usage.cost_usd if usage is not None else 0.0


def _fmt(value: Any) -> str:
    return "(vide)" if value is None or value == "" else str(value)


class SandboxService:
    def __init__(self, repo: SandboxRepository, llm: LlmClient) -> None:
        self._repo = repo
        self._llm = llm

    async def prepare(self, agent: str, slug: str) -> SandboxPrepared:
        """404 commerce inconnu, 409 données manquantes, 503 fiche absente. Statut DISCARDED accepté (c'est un test)."""
        if agent not in SANDBOX_AGENTS:
            raise SandboxError("Bac à sable disponible pour Outreach, Copywriter et Concierge seulement.", 422)
        business = await self._repo.get_business(slug)
        if business is None:
            raise SandboxError(f"Commerce « {slug} » introuvable.", 404)
        try:
            profile = await self._repo.get_profile(agent)
        except LookupError as exc:
            raise SandboxError(str(exc), 503) from exc
        if agent == "OUTREACH":
            return SandboxPrepared(agent, business, profile, prospect=self._prospect(business))
        if agent == "COPYWRITER":
            if not business.get("raw_data"):
                raise SandboxError("Ce commerce n'a pas de données brutes (raw_data) : génération impossible.", 409)
            try:
                raw = RawBusiness.model_validate(business["raw_data"])
            except ValidationError:
                raise SandboxError("Données brutes du commerce illisibles : génération impossible.", 409) from None
            try:
                check_required_facts(raw)
            except CopywriterError as exc:
                raise SandboxError(str(exc), 409) from None
            return SandboxPrepared(agent, business, profile, raw=raw)
        if not business.get("site_config"):
            raise SandboxError("Ce commerce n'a pas encore de site généré.", 409)
        raw_dict = business.get("raw_data")
        raw_model: RawBusiness | None = None
        if raw_dict:
            try:
                raw_model = RawBusiness.model_validate(raw_dict)
            except ValidationError:
                raise SandboxError("Données brutes du commerce illisibles.", 409) from None
        facts = await self._repo.get_client_facts(business["id"])
        return SandboxPrepared(agent, business, profile, raw=raw_model, facts=facts)

    @staticmethod
    def _prospect(business: dict[str, Any]) -> Prospect:
        raw = business.get("raw_data")
        if not raw:
            raise SandboxError("Ce commerce n'a pas de données brutes (raw_data) : rédaction impossible.", 409)
        siret = business.get("siret") or ""
        return Prospect(
            business_id=business["id"], slug=business["slug"], name=business["name"], niche=business["niche"],
            city=raw.get("city") or "", phone=business.get("phone") or "", siren=siret[:9],
            rating=raw.get("rating"), review_count=int(raw.get("review_count") or 0),
            old_website_url=business.get("old_website_url"), audit_score=business.get("audit_score"),
        )

    async def run_column(self, prepared: SandboxPrepared, instructions: str, request: str | None) -> ColumnResult:
        """Une exécution avec ``instructions`` ; toute erreur est convertie en message générique + coût engagé."""
        profile = prepared.profile.model_copy(update={"instructions": instructions})
        try:
            if prepared.agent == "OUTREACH":
                return await self._outreach(prepared, profile)
            if prepared.agent == "COPYWRITER":
                return await self._copywriter(prepared, profile)
            assert request is not None
            return await self._concierge(prepared, profile, request)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 — jamais le texte de l'exception (il pourrait reprendre la saisie)
            logger.warning("Bac à sable %s en échec (%s)", prepared.agent, type(exc).__name__)
            usage = getattr(exc, "usage", None)
            domain = isinstance(exc, OutreachError | CopywriterError | ConciergeError)
            message = ERROR_REJECTED if domain and not _is_llm_failure(exc) else ERROR_UNAVAILABLE
            return ColumnResult(None, message, _cost(usage if isinstance(usage, LlmUsage) else None))

    async def _outreach(self, prepared: SandboxPrepared, profile: AgentProfile) -> ColumnResult:
        assert prepared.prospect is not None
        p = prepared.prospect
        body, usage, warnings = await draft_body_with_warnings(p, self._llm, profile)
        settings = get_settings()
        demo_url, _, _ = message_parts(p)
        message = compose_message(body, demo_url, settings.outreach_sender_name, settings.brand_name)
        output = {
            "angle": pick_angle(p).id, "message": message, "body": to_gsm7(body.strip()),
            "warnings": list(warnings), "length": septets(to_gsm7(message)),
        }
        return ColumnResult(output, None, _cost(usage))

    async def _copywriter(self, prepared: SandboxPrepared, profile: AgentProfile) -> ColumnResult:
        assert prepared.raw is not None
        generation = await generate_site_config(prepared.raw, self._llm, profile, seed=prepared.business["slug"])
        config = generation.config
        services = [{"name": s.name, "price": s.price, "description": s.description} for s in config.services_or_menu]
        faq = [{"question": f.question, "answer": f.answer} for f in (config.faq or [])]
        texts = [config.hero.headline, config.hero.subheadline]
        texts += [s["description"] for s in services if s["description"]]
        texts += [f["answer"] for f in faq]
        cliches = sorted({c for t in texts for c in find_cliches(t)})
        output = {
            "headline": config.hero.headline, "subheadline": config.hero.subheadline,
            "cta_text": config.hero.cta_text, "services": services, "faq": faq,
            "cliches": cliches, "attempts": generation.attempts,
        }
        return ColumnResult(output, None, _cost(generation.usage))

    async def _concierge(self, prepared: SandboxPrepared, profile: AgentProfile, request: str) -> ColumnResult:
        proposal = await propose_edit(
            prepared.business["site_config"], prepared.raw, request, self._llm, profile, prepared.facts
        )
        changes = [
            f"{c.get('label', '')} : {_fmt(c.get('before'))} → {_fmt(c.get('after'))}" for c in proposal.changes
        ]
        output = {"summary": proposal.summary, "changes": changes, "unsupported": list(proposal.unsupported)}
        return ColumnResult(output, None, _cost(proposal.usage))


def _is_llm_failure(exc: BaseException) -> bool:
    """Panne du service IA (directe, ou enveloppée par une erreur métier construite ``from LlmError``)."""
    return isinstance(exc, LlmError) or isinstance(exc.__cause__, LlmError)
