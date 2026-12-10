"""Certificats HTTPS des domaines des commerçants (Cloudflare for SaaS) : état lisible pour le QG et nettoyage.

Un domaine client enregistré (``businesses.custom_domain``, toujours ``www.<domaine>``) doit avoir son « nom d'hôte
personnalisé » chez Cloudflare ; un nom qui ne correspond plus à aucun commerce (domaine changé, retiré, site supprimé
par la purge) est supprimé par le nettoyage quotidien, pour ne pas consommer le quota gratuit (100 noms).
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

import httpx

from core.config import Settings, get_settings
from core.database import fetch_all
from core.domains import InvalidDomainError, normalize_domain
from integrations.cloudflare_saas import CloudflareSaas, CustomHostname

logger = logging.getLogger("vitro.custom_hostnames")

FAILED_STATUSES = frozenset({"blocked", "moved", "deleted", "test_failed", "test_blocked"})
FAILED_SSL = frozenset({"validation_timed_out", "issuance_timed_out", "expired", "deleted", "deactivated"})
SWEEP_MIN_AGE = timedelta(hours=1)  # un nom tout juste créé n'est jamais supprimé (domaine en cours d'enregistrement)
SWEEP_MAX_DELETIONS = 20  # au-delà : rien n'est supprimé (échec fermé), à regarder à la main


def saas_client(http: httpx.AsyncClient, settings: Settings | None = None) -> CloudflareSaas | None:
    """Client Cloudflare, ou None si le jeton ou la zone manquent (fonction désactivée)."""
    s = settings or get_settings()
    if not s.custom_hostnames_enabled or s.cloudflare_api_token is None or s.cloudflare_zone_id is None:
        return None
    return CloudflareSaas(http, s.cloudflare_api_token.get_secret_value().strip(), s.cloudflare_zone_id)


def certificate_view(found: CustomHostname | None, *, enabled: bool = True) -> dict[str, Any]:
    """État pour le QG : ``disabled`` (pas de jeton), ``missing``, ``pending``, ``active`` ou ``error``."""
    if not enabled:
        return {"state": "disabled", "hostnameStatus": None, "sslStatus": None, "errors": []}
    if found is None:
        return {"state": "missing", "hostnameStatus": None, "sslStatus": None, "errors": []}
    if found.active:
        state = "active"
    elif found.status in FAILED_STATUSES or found.ssl_status in FAILED_SSL:
        state = "error"
    else:
        state = "pending"
    return {"state": state, "hostnameStatus": found.status, "sslStatus": found.ssl_status, "errors": list(found.errors)}


def _forms(domain: str) -> set[str]:
    """Le domaine tel qu'enregistré, plus ses formes ``<apex>`` et ``www.<apex>`` (anciennes lignes sans www)."""
    forms = {domain.strip().lower()}
    try:
        apex = normalize_domain(domain)
    except InvalidDomainError:
        return forms
    return forms | {apex, f"www.{apex}"}


async def domains_in_use(db: Any) -> set[str]:
    """Tous les domaines clients enregistrés, sous toutes leurs formes (pagination et ordre explicite)."""
    rows = await fetch_all(db.table("businesses").select("id,custom_domain"), "id")
    in_use: set[str] = set()
    for r in rows:
        if r.get("custom_domain"):
            in_use |= _forms(str(r["custom_domain"]))
    return in_use


def _sweepable(hostname: str, reserved: tuple[str, ...]) -> bool:
    """Seuls les noms de la forme ``www.<domaine valide>`` hors de nos propres domaines peuvent être supprimés."""
    name = hostname.strip().lower()
    if any(name == r or name.endswith(f".{r}") for r in reserved if r):
        return False
    try:
        apex = normalize_domain(name)
    except InvalidDomainError:
        return False
    return name == f"www.{apex}"


async def sweep_orphans(db: Any, saas: CloudflareSaas, now: datetime, *, reserved: tuple[str, ...] = ()) -> int:
    """Supprime les noms Cloudflare ``www.<domaine>`` qui ne correspondent plus à aucun commerce (créés il y a plus
    d'une heure). Nos propres domaines (``reserved``) et tout autre nom ne sont jamais touchés.
    Lecture de la base en échec : exception, rien n'est supprimé. Plus de 20 orphelins : rien n'est supprimé."""
    in_use = await domains_in_use(db)
    reserved = tuple(r.strip().lower() for r in reserved)
    orphans = [
        h for h in await saas.list_all()
        if _sweepable(h.hostname, reserved) and h.hostname.lower() not in in_use
        and h.created_at is not None and now - h.created_at >= SWEEP_MIN_AGE
    ]
    if len(orphans) > SWEEP_MAX_DELETIONS:
        logger.warning("Certificats : %s noms orphelins (> %s), rien n'est supprimé : à vérifier dans Cloudflare",
                       len(orphans), SWEEP_MAX_DELETIONS)
        return 0
    for h in orphans:
        await saas.delete(h.id)
    if orphans:
        logger.info("Certificats : %s nom(s) orphelin(s) supprimé(s)", len(orphans))
    return len(orphans)
