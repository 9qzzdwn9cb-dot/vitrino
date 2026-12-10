"""Certificats HTTPS des domaines des commerçants : API « Custom Hostnames » de Cloudflare for SaaS.

Le commerçant crée ``www.<son-domaine>`` en CNAME vers la cible Vitro (``VITRO_CUSTOM_DOMAIN_CNAME_TARGET``) ; ici on
déclare ce nom à Cloudflare, qui émet le certificat (validation HTTP automatique une fois le CNAME en place) et envoie
le trafic à l'origine de repli (le tunnel). Jeton limité à la zone, permission « SSL and Certificates : Edit ».
Ne journalise jamais le jeton.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

import httpx

logger = logging.getLogger("vitro.cloudflare")

API_URL = "https://api.cloudflare.com/client/v4"
TIMEOUT_SECONDS = 10.0
MAX_ATTEMPTS = 3
BACKOFF_SECONDS = 1.0
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
PAGE_SIZE = 50
MAX_PAGES = 40  # 2 000 noms au plus (l'offre gratuite en couvre 100)


class CloudflareError(RuntimeError):
    """Échec d'appel. ``status_code`` = code HTTP (None si réseau)."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class CustomHostname:
    id: str
    hostname: str
    status: str  # « active » quand Cloudflare sert le nom
    ssl_status: str  # « active » quand le certificat est émis
    created_at: datetime | None = None
    errors: tuple[str, ...] = field(default_factory=tuple)

    @property
    def active(self) -> bool:
        return self.status == "active" and self.ssl_status == "active"


def _parse(result: dict[str, Any]) -> CustomHostname:
    ssl = result.get("ssl") if isinstance(result.get("ssl"), dict) else {}
    errors: list[str] = [str(e) for e in result.get("verification_errors") or [] if e]
    for item in ssl.get("validation_errors") or []:
        message = item.get("message") if isinstance(item, dict) else item
        if message:
            errors.append(str(message))
    created: datetime | None = None
    if isinstance(result.get("created_at"), str):
        try:
            created = datetime.fromisoformat(result["created_at"].replace("Z", "+00:00"))
        except ValueError:
            created = None
        if created is not None and created.tzinfo is None:
            created = created.replace(tzinfo=UTC)
    return CustomHostname(
        id=str(result.get("id") or ""),
        hostname=str(result.get("hostname") or ""),
        status=str(result.get("status") or "unknown"),
        ssl_status=str(ssl.get("status") or "unknown"),
        created_at=created,
        errors=tuple(errors[:5]),
    )


class CloudflareSaas:
    """Client minimal de l'API Custom Hostnames, pour une zone."""

    def __init__(self, client: httpx.AsyncClient, token: str, zone_id: str) -> None:
        self._client, self._token, self._zone = client, token, zone_id

    async def _request(self, method: str, path: str, *, json: dict[str, Any] | None = None,
                       params: dict[str, Any] | None = None) -> dict[str, Any]:
        url = f"{API_URL}/zones/{quote(self._zone, safe='')}/custom_hostnames{path}"
        headers = {"Authorization": f"Bearer {self._token}"}
        last: CloudflareError | None = None
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                response = await self._client.request(method, url, json=json, params=params, headers=headers,
                                                      timeout=TIMEOUT_SECONDS)
            except httpx.TransportError as exc:
                last = CloudflareError(f"Cloudflare injoignable : {type(exc).__name__}")
            else:
                code = response.status_code
                try:
                    body = response.json()
                except ValueError:
                    body = {}
                if 200 <= code < 300 and isinstance(body, dict) and body.get("success", True):
                    return body
                messages = [str(e.get("message")) for e in (body.get("errors") or []) if isinstance(e, dict)] \
                    if isinstance(body, dict) else []
                last = CloudflareError(f"Cloudflare HTTP {code}" + (f" : {'; '.join(messages)[:200]}" if messages else ""),
                                       status_code=code)
                if code not in RETRY_STATUSES:
                    break
            if attempt < MAX_ATTEMPTS:
                logger.warning("Cloudflare : essai %s en échec (%s)", attempt, last.status_code or "réseau")
                await asyncio.sleep(BACKOFF_SECONDS * 2 ** (attempt - 1))
        assert last is not None
        raise last

    async def find(self, hostname: str) -> CustomHostname | None:
        hostname = hostname.strip().lower()
        body = await self._request("GET", "", params={"hostname": hostname})
        for result in body.get("result") or []:
            if isinstance(result, dict) and str(result.get("hostname", "")).lower() == hostname:
                return _parse(result)
        return None

    async def create(self, hostname: str) -> CustomHostname:
        body = await self._request("POST", "", json={"hostname": hostname, "ssl": {"method": "http", "type": "dv"}})
        result = body.get("result")
        if not isinstance(result, dict):
            raise CloudflareError("Cloudflare : réponse inattendue")
        return _parse(result)

    async def ensure(self, hostname: str) -> CustomHostname:
        """Le nom existe-t-il ? Sinon on le crée. Idempotent, même si une création réussie a perdu sa réponse."""
        found = await self.find(hostname)
        if found is not None:
            return found
        try:
            return await self.create(hostname)
        except CloudflareError:
            found = await self.find(hostname)
            if found is not None:
                return found
            raise

    async def delete(self, hostname_id: str) -> None:
        await self._request("DELETE", f"/{quote(hostname_id, safe='')}")

    async def remove(self, hostname: str) -> bool:
        """Supprime le nom s'il existe ; vrai s'il a été supprimé."""
        found = await self.find(hostname)
        if found is None:
            return False
        await self.delete(found.id)
        return True

    async def list_all(self) -> list[CustomHostname]:
        out: list[CustomHostname] = []
        for page in range(1, MAX_PAGES + 1):
            body = await self._request("GET", "", params={"page": page, "per_page": PAGE_SIZE})
            results = [r for r in body.get("result") or [] if isinstance(r, dict)]
            out += [_parse(r) for r in results]
            info = body.get("result_info") if isinstance(body.get("result_info"), dict) else {}
            total_pages = int(info.get("total_pages") or 1)
            if page >= total_pages or len(results) < PAGE_SIZE:
                return out
        raise CloudflareError("Cloudflare : trop de noms personnalisés pour être listés")
