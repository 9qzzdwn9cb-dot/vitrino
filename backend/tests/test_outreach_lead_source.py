"""Fin imposée du SMS selon la provenance de la fiche (HUNTER / MANUAL / INBOUND)."""

from __future__ import annotations

import pytest

from agents.outreach import Prospect, body_budget, compose_message, footer, message_parts, select_prospects
from core.config import get_settings
from core.sms import MAX_SEGMENTS, is_gsm7, septets, sms_segments

OLD = "Alex, Vitrino - numéro trouvé sur votre fiche Google. Répondez STOP pour ne plus recevoir de message."


def test_hunter_and_manual_footers_are_unchanged() -> None:
    assert footer("Alex", "Vitrino") == OLD
    assert footer("Alex", "Vitrino", "HUNTER") == OLD
    assert footer("Alex", "Vitrino", "MANUAL") == OLD


def test_inbound_footer_cites_the_message_and_domain() -> None:
    text = footer("Alex", "Vitrino", "INBOUND", "vitrino.test")
    assert text == "Alex, Vitrino - suite à votre message sur vitrino.test. Répondez STOP pour ne plus recevoir de message."
    assert "fiche Google" not in text and "STOP" in text
    assert is_gsm7(text)  # « à » appartient à l'alphabet GSM-7 : pas de translittération


def test_inbound_domain_comes_from_settings_never_hardcoded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_MARKETING_DOMAIN", "exemple-marque.test")
    get_settings.cache_clear()
    try:
        assert "sur exemple-marque.test." in footer("Alex", "Vitrino", "INBOUND")
        monkeypatch.delenv("VITRO_MARKETING_DOMAIN")
        monkeypatch.setenv("VITRO_PREVIEW_BASE_DOMAIN", "demos.test")
        get_settings.cache_clear()
        assert "sur demos.test." in footer("Alex", "Vitrino", "INBOUND")  # repli : domaine des démos
    finally:
        get_settings.cache_clear()


def test_inbound_budget_uses_the_inbound_footer() -> None:
    url = "https://a.vitrino.test"
    old, new = footer("Alex", "Vitrino"), footer("Alex", "Vitrino", "INBOUND", "vitrino.test")
    assert body_budget(url, new) == 306 - septets(url) - septets(new) - 2
    assert body_budget(url, new) != body_budget(url, old)

    prospect = Prospect(business_id="1", slug="a", name="A", niche="boulangerie", city="Lyon", phone="+33612345678",
                        siren="123456789", rating=None, review_count=0, old_website_url=None, audit_score=None,
                        lead_source="INBOUND")
    _, foot, budget = message_parts(prospect)
    assert "suite à votre message sur" in foot
    assert budget == body_budget(get_settings().demo_url("a"), foot)
    # Un corps qui remplit tout le budget reste en GSM-7 et en 2 SMS au plus.
    message = compose_message("x" * budget, get_settings().demo_url("a"), "Alex", "Vitrino", "INBOUND")
    assert is_gsm7(message) and sms_segments(message) <= MAX_SEGMENTS and message.endswith(foot)


def test_prospect_defaults_to_hunter_and_select_carries_lead_source() -> None:
    business = {"id": "b", "slug": "x", "name": "X", "niche": "boulangerie", "phone": "+33612345678",
                "siret": "12312312700003", "raw_data": {"city": "Lyon"}, "siret_status": "VERIFIED"}
    chosen, _ = select_prospects([business], set(), set(), set(), 5)
    assert chosen[0].lead_source == "HUNTER"
    chosen, _ = select_prospects([{**business, "lead_source": "INBOUND"}], set(), set(), set(), 5)
    assert chosen[0].lead_source == "INBOUND"


async def _draft_for(monkeypatch: pytest.MonkeyPatch, lead_source: str | None) -> dict[str, object]:
    """Passe un commerce READY_TO_SEND dans run_outreach (faux Supabase) et renvoie le payload du brouillon."""
    import json
    from typing import Any

    import agents.outreach as outreach
    from core.agents import AgentProfile
    from core.dnc import DoNotContact
    from core.llm import LlmResult, LlmUsage

    inserted: list[dict[str, Any]] = []
    biz = {"id": "b1", "slug": "dahlia-shop", "name": "Dahlia Shop", "niche": "fleuriste", "phone": "+33612345678",
           "siret": "12345678900011", "old_website_url": None, "audit_score": None, "siret_status": "VERIFIED",
           "raw_data": {"city": "Lyon", "rating": 4.8, "review_count": 104}}

    class Q:
        def __init__(self, name: str) -> None:
            self.name, self.start, self.cols = name, 0, ""

        def select(self, cols: str = "") -> "Q":
            self.cols = cols
            return self

        def eq(self, *_: Any) -> "Q": return self
        def in_(self, *_: Any) -> "Q": return self
        def order(self, *_: Any) -> "Q": return self

        def range(self, start: int, _end: int) -> "Q":
            self.start = start
            return self

        def insert(self, row: dict[str, Any]) -> "Q":
            inserted.append(row)
            return self

        async def execute(self) -> Any:
            data: list[dict[str, Any]] = []
            if self.name == "businesses" and self.start == 0:
                if self.cols == "id, lead_source":
                    if lead_source is None:
                        from postgrest.exceptions import APIError
                        raise APIError({"code": "42703", "message": "column businesses.lead_source does not exist"})
                    data = [{"id": "b1", "lead_source": lead_source}]
                else:
                    data = [dict(biz)]
            return type("R", (), {"data": data})()

    class Db:
        def table(self, name: str) -> Q: return Q(name)

    class Llm:
        async def generate_json(self, **_: Any) -> LlmResult:
            body = "Bonjour, j'ai préparé un site pour votre commerce, visible au lien ci-dessous. Essai gratuit une semaine."
            return LlmResult(text=json.dumps({"body": body}), usage=LlmUsage("fake", 10, 10, 0))

    async def profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="OUTREACH", display_name="Outreach")

    async def no_dnc(*_: Any, **__: Any) -> DoNotContact:
        return DoNotContact()

    monkeypatch.setattr(outreach, "load_do_not_contact", no_dnc)
    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    report = await outreach.run_outreach(db=Db(), llm=Llm())  # type: ignore[arg-type]
    assert report.drafted == ["dahlia-shop"]
    payload: dict[str, object] = inserted[0]["payload"]
    return payload


async def test_run_outreach_uses_inbound_footer_for_inbound_business(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = await _draft_for(monkeypatch, "INBOUND")
    assert "suite à votre message sur" in str(payload["footer"]) and str(payload["message"]).endswith(str(payload["footer"]))
    assert is_gsm7(str(payload["message"]))


@pytest.mark.parametrize("source", ["HUNTER", "MANUAL", None])  # None : migration 034 non appliquée
async def test_run_outreach_keeps_google_source_otherwise(monkeypatch: pytest.MonkeyPatch, source: str | None) -> None:
    payload = await _draft_for(monkeypatch, source)
    assert "numéro trouvé sur votre fiche Google" in str(payload["footer"])
