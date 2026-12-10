"""Affiche « laissez-nous un avis » : QR code (SVG) vers la page publique /avis du site du commerce.

Seul le QR est produit ici ; le QG compose l'affiche autour. Fonctions pures (aucun réseau, aucune base).
L'URL publique suit la règle du site-template (``public-url.ts``) : ``https://<custom_domain>`` si le client en a un,
sinon ``https://<slug>.<PREVIEW_BASE_DOMAIN>`` (jamais de domaine en dur).
"""

from __future__ import annotations

import io
import re
from typing import Final

import segno

from core.config import get_settings

REVIEWS_PATH: Final = "/avis"
QR_ERROR_LEVEL: Final = "m"  # correction d'erreur M (~15 %)
QR_BORDER: Final = 4  # zone de silence minimale de la norme
_SCRIPT_RE: Final = re.compile(r"<\s*script|javascript:|\son\w+\s*=", re.IGNORECASE)


def public_reviews_url(slug: str, custom_domain: str | None) -> str:
    """URL publique de la page /avis du commerce."""
    domain = (custom_domain or "").strip().lower()
    base = f"https://{domain}" if domain else get_settings().demo_url(slug)
    return base + REVIEWS_PATH


def reviews_qr_svg(url: str) -> bytes:
    """SVG du QR code seul (UTF-8) : correction M, bordure 4, sans script ; ``url`` doit être en https."""
    if not url.startswith("https://"):
        raise ValueError("le QR code ne pointe que vers une URL https://")
    qr = segno.make(url, error=QR_ERROR_LEVEL, micro=False, boost_error=False)  # boost_error=False : niveau M exact
    buffer = io.BytesIO()
    qr.save(buffer, kind="svg", border=QR_BORDER, scale=10, dark="#000000", light="#ffffff", xmldecl=False,
            svgns=True, nl=False, title=None, desc=None)
    svg = buffer.getvalue()
    if _SCRIPT_RE.search(svg.decode("utf-8")):  # garde-fou : un SVG servi par l'API ne contient jamais de script
        raise ValueError("SVG inattendu")
    return svg


__all__ = ["REVIEWS_PATH", "public_reviews_url", "reviews_qr_svg"]
