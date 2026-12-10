"""Reconnaissance des liens de réservation en ligne de partenaires (Planity, Doctolib, Treatwell, Zenchef, TheFork)."""

from __future__ import annotations

from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

# Domaines (sous-domaines inclus). Les liens Google « reserve » ne sont PAS des liens partenaires.
BOOKING_DOMAINS: tuple[str, ...] = (
    "planity.com", "doctolib.fr", "treatwell.fr", "zenchef.com", "thefork.fr", "thefork.com", "lafourchette.com",
)
# Zenchef et TheFork/LaFourchette réservent une table ; les autres, un rendez-vous.
TABLE_DOMAINS: tuple[str, ...] = ("zenchef.com", "thefork.fr", "thefork.com", "lafourchette.com")
_TRACKING_PARAMS = ("fbclid", "gclid", "msclkid", "mc_cid", "mc_eid", "igshid")


def _host_matches(host: str, domains: tuple[str, ...]) -> bool:
    return any(host == d or host.endswith("." + d) for d in domains)


def booking_url(url: str | None) -> str | None:
    """URL https propre d'un partenaire de réservation, sinon None.

    ``http://`` est remonté en ``https://`` (ces partenaires sont tous en https) ; paramètres de suivi
    (``utm_*``, ``fbclid``…) et ancre retirés ; identifiants dans l'URL et ports refusés."""
    if not url or len(url) > 2048:
        return None
    try:
        parts = urlsplit(url.strip())
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host or port or parts.username or parts.password:
        return None
    if not _host_matches(host, BOOKING_DOMAINS):
        return None
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
             if not k.lower().startswith("utm_") and k.lower() not in _TRACKING_PARAMS]
    return urlunsplit(("https", host, parts.path, urlencode(query), ""))


def booking_cta_text(url: str) -> str:
    """Texte du bouton, imposé par le code selon le partenaire."""
    host = (urlsplit(url).hostname or "").lower()
    return "Réserver une table" if _host_matches(host, TABLE_DOMAINS) else "Prendre rendez-vous"
