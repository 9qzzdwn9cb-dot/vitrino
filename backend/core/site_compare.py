"""Comparateur « ancien site / démo » : constats et texte à copier, construits uniquement à partir de mesures.

Module pur (aucune I/O). Une mesure absente (``None``) ne produit aucun constat ; rien n'est stocké ni inventé.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict

from core.booking import booking_url
from integrations.pagespeed import MobileAudit
from schemas.site_config import SiteConfig

PARIS = ZoneInfo("Europe/Paris")
SLOW_LCP_SECONDS = 4.0
GOOD_LCP_SECONDS = 2.5
HEAVY_PAGE_KB = 3000
SHARE_MAX_CHARS = 400
# Du plus fort au plus faible : le texte à copier retient les 1 à 2 premiers constats présents.
OLD_PRIORITY = ("unreachable", "slow", "no_viewport", "heavy", "score")

Side = Literal["old", "demo"]


class DemoFacts(BaseModel):
    """Ce que le site de démonstration affiche réellement (d'après le rendu du site-template)."""

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    has_phone: bool
    has_hours: bool
    review_count: int
    has_booking: bool


class Finding(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    side: Side
    kind: str
    text: str


class Comparison(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    findings: list[Finding]
    share_text: str


def demo_facts(config: SiteConfig) -> DemoFacts:
    """Faits affichables par le site-template.

    - Le bouton fixe en bas sur mobile reprend ``hero.cta_link`` : c'est un bouton Appeler seulement si le lien est
      ``tel:`` ; un bouton de réservation seulement si le lien est celui d'un partenaire reconnu (Planity, Doctolib…).
      Un lien d'itinéraire Google Maps (repli sans téléphone) n'est ni l'un ni l'autre.
    - Les horaires sont obligatoires dans le contrat, mais le Copywriter écrit « Horaires : nous contacter » faute
      de données : ils ne comptent que si une ligne contient un chiffre.
    - Les avis : le nombre ``review_count`` est affiché (section avis ou ligne de note du hero) quand il est > 0.
    """
    link = config.hero.cta_link
    return DemoFacts(
        has_phone=link.startswith("tel:"),
        has_hours=any(re.search(r"\d", line) for line in config.practical_info.hours),
        review_count=config.social_proof.review_count,
        has_booking=booking_url(link) is not None,
    )


def fr_number(value: float, decimals: int = 1) -> str:
    """Format français : virgule décimale, espace comme séparateur de milliers."""
    text = f"{value:,.{decimals}f}".replace(",", " ").replace(".", ",")
    return text


def paris_date(moment: datetime) -> str:
    return moment.astimezone(PARIS).strftime("%d/%m/%Y")


def _old_findings(old: MobileAudit) -> list[Finding]:
    def add(kind: str, text: str) -> None:
        out.append(Finding(side="old", kind=kind, text=text))

    out: list[Finding] = []
    if old.unreachable:
        add("unreachable", "Le site actuel ne s'affiche pas correctement (Google n'a pas pu le charger).")
        return out
    if old.lcp_seconds is not None and old.lcp_seconds >= SLOW_LCP_SECONDS:
        add("slow", f"Sur mobile, l'élément principal s'affiche en {fr_number(old.lcp_seconds)} s "
                    f"(Google recommande moins de {fr_number(GOOD_LCP_SECONDS)} s).")
    if old.page_weight_kb is not None and old.page_weight_kb >= HEAVY_PAGE_KB:
        add("heavy", f"La page pèse {fr_number(old.page_weight_kb / 1000)} Mo sur mobile.")
    if old.mobile_viewport is False:
        add("no_viewport", "Google signale que l'affichage n'est pas optimisé pour les téléphones.")
    if old.final_url is not None and old.final_url.lower().startswith("http://"):
        add("not_https", "Le site n'est pas sécurisé (pas de cadenas https).")
    add("score", f"Score mobile Google : {old.score}/100.")
    return out


def _demo_findings(facts: DemoFacts, demo_score: int | None) -> list[Finding]:
    out: list[Finding] = []
    if facts.has_phone:
        out.append(Finding(side="demo", kind="call_button", text="Bouton Appeler toujours visible en bas de l'écran sur mobile."))
    if facts.has_hours:
        out.append(Finding(side="demo", kind="hours", text="Horaires d'ouverture affichés."))
    if facts.review_count > 0:
        out.append(Finding(side="demo", kind="reviews", text=f"{fr_number(facts.review_count, 0)} avis Google affichés."))
    if facts.has_booking:
        out.append(Finding(side="demo", kind="booking", text="Lien de réservation en ligne."))
    if demo_score is not None:
        out.append(Finding(side="demo", kind="demo_score", text=f"Score mobile Google : {demo_score}/100."))
    return out


def _share_text(old_findings: list[Finding], demo_findings: list[Finding], measured_at: datetime) -> str:
    strongest = [f for kind in OLD_PRIORITY for f in old_findings if f.kind == kind][:2]
    demo_part = ""
    if demo_findings:
        demo_part = "Nouvelle version : " + " ".join(f.text for f in demo_findings)
    head = f"Ancien site (mesure Google PageSpeed du {paris_date(measured_at)}) : "
    options: list[str] = []
    if strongest:
        options.append(head + " ".join(f.text for f in strongest))
        options.append(head + strongest[0].text)  # un seul constat si le texte est trop long
    for old_part in options or [""]:
        text = "\n".join(p for p in (old_part, demo_part) if p)
        if len(text) <= SHARE_MAX_CHARS:
            return text
    return ""


def build_comparison(
    old: MobileAudit | None,
    hunt_score: int | None,  # noqa: ARG001 - score de la chasse : affiché par l'appelant, jamais mélangé aux constats
    facts: DemoFacts,
    demo_score: int | None,
    measured_at: datetime,
) -> Comparison:
    old_findings = _old_findings(old) if old is not None else []
    demo_findings = _demo_findings(facts, demo_score)
    # Le score de la démo reste affiché dans les constats mais pas dans le texte à copier : seul l'ancien
    # site est « mesuré » dans la phrase, la nouvelle version cite ses faits.
    share_demo = [f for f in demo_findings if f.kind != "demo_score"]
    return Comparison(
        findings=old_findings + demo_findings,
        share_text=_share_text(old_findings, share_demo, measured_at),
    )
