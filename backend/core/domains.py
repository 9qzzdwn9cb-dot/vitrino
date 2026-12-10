"""Branchement du domaine d'un commerçant : normalisation, résolution DNS (DoH), diagnostic.

Choix A1 : `www.<domaine>` en CNAME vers la cible Vitro ; le domaine nu est redirigé vers www par le registrar.
On ne touche jamais aux MX. Aucune requête n'est envoyée au domaine du client (anti-SSRF) : uniquement
Cloudflare DoH et rdap.org, deux URL fixes.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from core.config import get_settings

logger = logging.getLogger(__name__)

DOH_URL = "https://cloudflare-dns.com/dns-query"
RDAP_URL = "https://rdap.org/domain/"
TIMEOUT_SECONDS = 4.0
RETRIES = 2
MAX_REDIRECTS = 3

_LABEL_RE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_TLD_RE = re.compile(r"[a-z]{2,63}|xn--[a-z0-9-]{1,59}")  # même règle que dashboard/src/lib/domain.ts
# Extensions à deux niveaux acceptées (sinon : domaine principal à 2 labels, sans sous-domaine).
SECOND_LEVEL_SUFFIXES = frozenset({"co.uk", "org.uk", "me.uk", "asso.fr", "com.fr", "nom.fr", "tm.fr", "com.es", "com.pt"})


class DomainError(Exception):
    """Base des erreurs de ce module."""


class InvalidDomainError(DomainError):
    """Domaine saisi invalide (message français affichable)."""


class DnsLookupError(DomainError):
    """La résolution DNS a échoué (réseau, 5xx, réponse illisible)."""


# --- Normalisation -------------------------------------------------------------------------------------


def normalize_domain(raw: str) -> str:
    """Ramène une saisie libre au domaine apex (sans schéma, chemin, port, point final ni `www.`)."""
    text = (raw or "").strip()
    if not text:
        raise InvalidDomainError("Saisissez le nom de domaine du commerçant.")
    if not text.isascii():
        raise InvalidDomainError(
            "Le domaine contient des caractères non ASCII : saisissez sa forme punycode (xn--…)."
        )
    text = text.lower()
    if "://" in text:
        text = text.split("://", 1)[1]
    elif text.startswith("//"):
        text = text[2:]
    text = re.split(r"[/?#]", text, maxsplit=1)[0]
    if "@" in text:
        text = text.rsplit("@", 1)[1]
    if text.startswith("["):
        raise InvalidDomainError("Saisissez un nom de domaine, pas une adresse IP.")
    text = text.rsplit(":", 1)[0] if re.search(r":\d*$", text) else text
    text = text.rstrip(".")
    while text.startswith("www."):
        text = text[4:]
    if not text:
        raise InvalidDomainError("Saisissez le nom de domaine du commerçant.")
    if len(text) > 253:
        raise InvalidDomainError("Nom de domaine trop long (253 caractères maximum).")
    try:
        ipaddress.ip_address(text)
    except ValueError:
        pass
    else:
        raise InvalidDomainError("Saisissez un nom de domaine, pas une adresse IP.")
    if text == "localhost" or text.endswith(".localhost"):
        raise InvalidDomainError("« localhost » n'est pas un domaine valide.")
    labels = text.split(".")
    if len(labels) < 2:
        raise InvalidDomainError("Le domaine doit contenir une extension (ex. monsite.fr).")
    if not all(_LABEL_RE.fullmatch(label) for label in labels) or not _TLD_RE.fullmatch(labels[-1]):
        raise InvalidDomainError("Nom de domaine invalide : lettres, chiffres et tirets uniquement.")
    max_labels = 3 if ".".join(labels[-2:]) in SECOND_LEVEL_SUFFIXES else 2
    if len(labels) > max_labels:
        raise InvalidDomainError("Saisissez le domaine principal (ex. martin.fr), sans sous-domaine.")
    settings = get_settings()
    for own in {settings.preview_base_domain.lower(), settings.effective_marketing_domain.lower()}:
        if text == own or text.endswith("." + own):
            raise InvalidDomainError("Ce domaine appartient à la marque : saisissez celui du commerçant.")
    return text


# --- Gestionnaire DNS ----------------------------------------------------------------------------------

_PROVIDERS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("ovh", "OVH", ("ovh.net", "ovh.ca", "anycast.me")),
    ("ionos", "IONOS", ("ui-dns.com", "ui-dns.de", "ui-dns.org", "ui-dns.biz")),
    ("gandi", "Gandi", ("gandi.net",)),
    ("godaddy", "GoDaddy", ("domaincontrol.com",)),
    ("hostinger", "Hostinger", ("dns-parking.com", "hostinger.com", "hostinger.fr", "hostinger.eu")),
    ("lws", "LWS", ("lwsdns.com",)),
    ("o2switch", "o2switch", ("o2switch.net",)),
    ("cloudflare", "Cloudflare", ("ns.cloudflare.com",)),
    ("google", "Squarespace (ex-Google Domains)", ("googledomains.com", "squarespacedns.com")),
    ("wix", "Wix", ("wixdns.net",)),
)


def detect_provider(nameservers: list[str]) -> dict[str, str]:
    """Gestionnaire DNS déduit des serveurs de noms (suffixe de domaine) ; `other` si inconnu."""
    for ns in nameservers:
        host = ns.lower().rstrip(".")
        for key, label, suffixes in _PROVIDERS:
            if any(host == s or host.endswith("." + s) for s in suffixes):
                return {"key": key, "label": label}
        if re.search(r"(^|\.)hostinger\.[a-z.]+$", host):
            return {"key": "hostinger", "label": "Hostinger"}
    return {"key": "other", "label": "Autre"}


# --- Résolution ----------------------------------------------------------------------------------------


async def _get_json(
    client: httpx.AsyncClient, url: str, params: dict[str, str], headers: dict[str, str]
) -> httpx.Response:
    last: Exception | None = None
    for attempt in range(RETRIES + 1):
        if attempt:
            await asyncio.sleep(0.4 * 2 ** (attempt - 1))
        try:
            resp = await client.get(url, params=params, headers=headers)
        except httpx.TimeoutException as exc:
            last = exc
            logger.warning("Délai dépassé (%s, essai %s)", urlparse(url).hostname, attempt + 1)
            continue
        except httpx.HTTPError as exc:
            last = exc
            logger.warning("Erreur réseau (%s) : %s", urlparse(url).hostname, type(exc).__name__)
            continue
        if resp.status_code == 429 or resp.status_code >= 500:
            last = httpx.HTTPStatusError("retry", request=resp.request, response=resp)
            logger.warning("HTTP %s (%s, essai %s)", resp.status_code, urlparse(url).hostname, attempt + 1)
            continue
        return resp
    raise DnsLookupError("Le service de résolution DNS ne répond pas.") from last


async def _query(client: httpx.AsyncClient, name: str, rtype: str) -> tuple[int, list[str]]:
    """Retourne (code DNS, valeurs). Les valeurs sont normalisées (minuscules, sans point final)."""
    resp = await _get_json(client, DOH_URL, {"name": name, "type": rtype}, {"Accept": "application/dns-json"})
    if resp.status_code != 200:
        raise DnsLookupError(f"Réponse DNS inattendue (HTTP {resp.status_code}).")
    try:
        data = resp.json()
        rcode = int(data.get("Status", 0))
        answers = data.get("Answer") or []
        wanted = {"A": 1, "NS": 2, "CNAME": 5, "MX": 15, "AAAA": 28}[rtype]
        values = [
            str(a["data"]).strip().lower().rstrip(".") for a in answers if isinstance(a, dict) and a.get("type") == wanted
        ]
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        logger.warning("Réponse DoH illisible pour un type %s", rtype)
        raise DnsLookupError("Réponse DNS illisible.") from exc
    if rcode not in (0, 3):  # SERVFAIL, REFUSED… : état inconnu, jamais présenté comme une propagation
        raise DnsLookupError("Le serveur DNS du domaine ne répond pas correctement : réessayez plus tard.")
    if rtype == "MX":
        values = [v for v in values if v]
    return rcode, values


async def fetch_registrar(apex: str) -> str | None:
    """Nom du registrar via RDAP (rdap.org, https, 3 redirections max). `None` en cas d'échec : donnée facultative."""
    url = RDAP_URL + quote(apex, safe="")
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, follow_redirects=False) as client:
            for _ in range(MAX_REDIRECTS + 1):
                resp = await client.get(url, headers={"Accept": "application/rdap+json"})
                if resp.is_redirect:
                    location = resp.headers.get("location", "")
                    nxt = str(resp.url.join(location))
                    if urlparse(nxt).scheme != "https":
                        return None
                    url = nxt
                    continue
                if resp.status_code != 200:
                    return None
                return _registrar_name(resp.json())
    except (httpx.HTTPError, ValueError) as exc:
        logger.info("RDAP indisponible : %s", type(exc).__name__)
    return None


def _registrar_name(data: Any) -> str | None:
    if not isinstance(data, dict):
        return None
    for entity in data.get("entities") or []:
        if not isinstance(entity, dict) or "registrar" not in (entity.get("roles") or []):
            continue
        vcard = entity.get("vcardArray")
        if isinstance(vcard, list) and len(vcard) > 1 and isinstance(vcard[1], list):
            for item in vcard[1]:
                if isinstance(item, list) and len(item) >= 4 and item[0] == "fn" and isinstance(item[3], str):
                    return item[3].strip()[:120] or None
    return None


async def resolve_records(apex: str) -> dict[str, Any]:
    """Interroge le DNS public. Lève `DnsLookupError` si la résolution échoue complètement."""
    www = f"www.{apex}"
    async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, follow_redirects=False) as client:
        jobs = {
            "ns": _query(client, apex, "NS"),
            "apex_a": _query(client, apex, "A"),
            "apex_aaaa": _query(client, apex, "AAAA"),
            "apex_cname": _query(client, apex, "CNAME"),
            "www_a": _query(client, www, "A"),
            "www_aaaa": _query(client, www, "AAAA"),
            "www_cname": _query(client, www, "CNAME"),
            "mx": _query(client, apex, "MX"),
        }
        results = dict(zip(jobs, await asyncio.gather(*jobs.values(), return_exceptions=True), strict=True))
    ok = {k: v for k, v in results.items() if not isinstance(v, BaseException)}
    if not ok:
        raise DnsLookupError("Impossible de joindre le service de résolution DNS.")
    if len(ok) < len(results):
        raise DnsLookupError("Résolution DNS incomplète : réessayez dans un instant.")

    def vals(key: str) -> list[str]:
        return ok[key][1]

    # NXDOMAIN (3) : le domaine n'existe pas.
    exists = ok["ns"][0] != 3 and ok["apex_a"][0] != 3
    www_has_cname = bool(vals("www_cname"))
    return {
        "exists": exists,
        "nameservers": sorted(set(vals("ns"))),
        "apex": {"a": vals("apex_a"), "aaaa": vals("apex_aaaa"), "cname": vals("apex_cname")},
        # Derrière un CNAME, le DoH renvoie les adresses de la cible : elles ne sont pas propres à www.
        "www": {
            "a": [] if www_has_cname else vals("www_a"),
            "aaaa": [] if www_has_cname else vals("www_aaaa"),
            "cname": vals("www_cname"),
        },
        "hasMail": bool(vals("mx")),
    }


# --- Diagnostic ----------------------------------------------------------------------------------------


def _norm_host(value: str) -> str:
    return value.strip().lower().rstrip(".")


def diagnose(records: dict[str, Any], target: str | None) -> tuple[str, list[str], list[str]]:
    """(statut, problèmes, notes) à partir des enregistrements résolus. Fonction pure."""
    problems: list[str] = []
    notes: list[str] = []
    if records.get("hasMail"):
        notes.append("Messagerie détectée : ne modifiez pas les lignes MX.")
    if not records.get("exists", True):
        problems.append("Domaine introuvable : vérifiez l'orthographe ou qu'il est bien acheté.")
        return "TO_FIX", problems, notes
    if not target:
        return "NO_TARGET", problems, notes
    want = _norm_host(target)
    www = records["www"]
    cnames = [_norm_host(c) for c in www["cname"]]
    addrs = list(www["a"]) + list(www["aaaa"])
    # Une chaîne CNAME résolue par le DoH renvoie aussi les A de la cible : on ne les compte qu'hors CNAME.
    if cnames:
        if want in cnames:
            return "CONNECTED", problems, notes
        problems.append(
            f"www pointe vers {cnames[0]} au lieu de {want} : modifiez le CNAME de www pour viser {want}."
        )
        return "TO_FIX", problems, notes
    if addrs:
        problems.append(
            f"www pointe vers {addrs[0]} (ancien site) : supprimez cet enregistrement "
            f"{'AAAA' if ':' in addrs[0] else 'A'} puis créez le CNAME vers {want}."
        )
        if records.get("provider") == "cloudflare":
            notes.append(
                "Chez Cloudflare, des adresses IP peuvent masquer un CNAME (nuage orange) : "
                "désactivez le proxy pour www et vérifiez que le CNAME pointe vers la cible."
            )
        return "TO_FIX", problems, notes
    return "PENDING", problems, notes


async def inspect_domain(apex: str, target: str | None) -> dict[str, Any]:
    """Inspection complète d'un domaine apex (déjà normalisé) : forme JSON camelCase du QG."""
    records, registrar = await asyncio.gather(resolve_records(apex), fetch_registrar(apex))
    records["provider"] = detect_provider(records["nameservers"])["key"]
    status, problems, notes = diagnose(records, target)
    return {
        "domain": apex,
        "canonical": f"www.{apex}",
        "provider": detect_provider(records["nameservers"]),
        "registrar": registrar,
        "nameservers": records["nameservers"],
        "records": {"apex": records["apex"], "www": records["www"]},
        "hasMail": records["hasMail"],
        "target": target,
        "status": status,
        "problems": problems,
        "notes": notes,
        "checkedAt": datetime.now(UTC).isoformat(),
    }


# --- Contrôle HTTPS avant redirection --------------------------------------------------------------------

HTTPS_TIMEOUT_SECONDS = 10.0


async def check_https(domain: str) -> str | None:
    """Joint `https://<domain>/` (certificat vérifié, sans suivre les redirections, sans cookie ni en-tête d'auth).

    Retourne `None` si le site répond (statut 200 à 399), sinon une raison courte affichable.
    Le domaine doit être celui enregistré et déjà validé par `normalize_domain` (jamais une saisie brute).
    """
    try:
        async with asyncio.timeout(HTTPS_TIMEOUT_SECONDS):
            async with httpx.AsyncClient(
                timeout=HTTPS_TIMEOUT_SECONDS, follow_redirects=False, verify=True, trust_env=False,
                headers={"User-Agent": "Mozilla/5.0 (compatible; domain-check)"},
            ) as client:
                async with client.stream("GET", f"https://{domain}/") as resp:  # corps jamais lu
                    code = resp.status_code
    except TimeoutError:
        return "délai dépassé"
    except httpx.ConnectError as exc:
        text = str(exc).lower()
        return "certificat non valide ou absent" if "certificate" in text or "ssl" in text else "connexion impossible"
    except httpx.TimeoutException:
        return "délai dépassé"
    except httpx.HTTPError as exc:
        logger.info("Contrôle HTTPS en échec : %s", type(exc).__name__)
        return "connexion impossible"
    if 200 <= code < 400:
        return None
    return f"HTTP {code}"
