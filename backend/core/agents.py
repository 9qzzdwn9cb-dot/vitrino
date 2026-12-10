"""Fiches agents (table ``agents``) : consignes éditables depuis le dashboard."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict
from supabase import AsyncClient

AgentName = Literal["HUNTER", "COPYWRITER", "OUTREACH", "CONCIERGE"]


class AgentDisabledError(RuntimeError):
    """L'agent a été désactivé depuis le dashboard."""


class AgentProfile(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: str
    display_name: str
    instructions: str = ""
    model: str | None = None
    enabled: bool = True


async def get_agent_profile(db: AsyncClient, name: AgentName) -> AgentProfile:
    """Charge la fiche d'un agent. Lève si l'agent est absent ou désactivé."""
    response = (
        await db.table("agents")
        .select("name, display_name, instructions, model, enabled")
        .eq("name", name)
        .limit(1)
        .execute()
    )
    if not response.data:
        raise LookupError(f"Agent {name} introuvable : migration 002 exécutée ?")
    profile = AgentProfile.model_validate(response.data[0])
    if not profile.enabled:
        raise AgentDisabledError(f"L'agent {profile.display_name} est désactivé.")
    return profile


async def is_agent_enabled(db: AsyncClient, name: str) -> bool:
    """Lit l'interrupteur d'un agent. Lève si la table est illisible ou l'agent absent."""
    response = await db.table("agents").select("enabled").eq("name", name).limit(1).execute()
    if not response.data:
        raise LookupError(f"Agent {name} introuvable : migration 002 exécutée ?")
    return bool(response.data[0]["enabled"])


async def pause_agent(db: AsyncClient, name: str) -> None:
    """Désactive un agent (coupe-circuit). Jamais de réactivation automatique : le fondateur le fait dans Équipe."""
    await db.table("agents").update({"enabled": False}).eq("name", name).execute()
