"""Outreach : accents manquants (nouvelle tentative, avertissements conservés, payload)."""

from __future__ import annotations

import json
from typing import Any

import pytest

import agents.outreach as outreach
from agents.outreach import OutreachError, build_system_prompt, draft_body, draft_body_with_warnings
from core.agents import AgentProfile
from core.dnc import DoNotContact
from core.llm import LlmResult, LlmUsage
from tests.test_outreach import GOOD_BODY, PROFILE, FakeLlm, business, make_prospect

BAD_ACCENT = "Bonjour Dahlia Shop, un site est pret pour vous, a tester gratuitement pendant une semaine."
BAD_ACCENT_RAW = "Bonjour Dahlia Shop, un site est prêt pour vous, à tester gratuitement pendant une semaine."  # ê -> pret
BAD_LINK = "Bonjour, regardez https://x.fr pour un site pret"


async def test_missing_accent_triggers_retry_with_feedback() -> None:
    llm = FakeLlm(BAD_ACCENT, GOOD_BODY)
    body, _, warnings = await draft_body_with_warnings(make_prospect(), llm, PROFILE)
    assert body == GOOD_BODY and warnings == [] and len(llm.calls) == 2
    feedback = llm.calls[1]["prompt"]
    assert "pret → prêt" in feedback and "a tester → à tester" in feedback and "disponible" in feedback


async def test_raw_circumflex_is_flagged_after_transliteration() -> None:
    llm = FakeLlm(BAD_ACCENT_RAW, GOOD_BODY)
    _, _, warnings = await draft_body_with_warnings(make_prospect(), llm, PROFILE)
    assert warnings == [] and len(llm.calls) == 2 and "pret → prêt" in llm.calls[1]["prompt"]


async def test_draft_kept_with_warnings_after_two_accent_only_failures() -> None:
    llm = FakeLlm(BAD_ACCENT, BAD_ACCENT)
    body, usage, warnings = await draft_body_with_warnings(make_prospect(), llm, PROFILE)
    assert body == BAD_ACCENT and warnings == ["pret → prêt", "a tester → à tester"]
    assert usage is not None and usage.input_tokens == 1000


async def test_draft_body_wrapper_keeps_signature() -> None:
    body, usage = await draft_body(make_prospect(), FakeLlm(BAD_ACCENT, BAD_ACCENT), PROFILE)
    assert body == BAD_ACCENT and usage is not None


async def test_other_problem_still_raises() -> None:
    with pytest.raises(OutreachError):
        await draft_body_with_warnings(make_prospect(), FakeLlm(BAD_LINK, BAD_LINK), PROFILE)


async def test_business_name_and_city_are_ignored() -> None:
    body = "Bonjour Le Telephone Rouge a Acces, un site a été préparé pour vous, à découvrir gratuitement une semaine."
    llm = FakeLlm(body)
    out, _, warnings = await draft_body_with_warnings(make_prospect(name="Le Telephone Rouge", city="Acces"), llm, PROFILE)
    assert out == body and warnings == [] and len(llm.calls) == 1


def test_rule_8_requires_accents() -> None:
    system = build_system_prompt(AgentProfile(name="OUTREACH", display_name="Outreach"))
    assert "Ne retire JAMAIS un accent" in system and "à tester" in system


async def test_payload_has_accent_warnings(monkeypatch: pytest.MonkeyPatch) -> None:
    inserted: list[dict[str, Any]] = []

    async def profile(*_: Any) -> Any:
        return PROFILE

    async def no_dnc(*_: Any, **__: Any) -> Any:
        return DoNotContact()

    class Q:
        def __init__(self, name: str) -> None:
            self.name = name
        def select(self, *_: Any) -> "Q": return self
        def eq(self, *_: Any) -> "Q": return self
        def in_(self, *_: Any) -> "Q": return self
        def order(self, *_: Any) -> "Q": return self
        def range(self, *_: Any) -> "Q": return self
        def insert(self, row: dict[str, Any]) -> "Q":
            inserted.append(row)
            return self
        async def execute(self) -> Any:
            rows = [business()] if self.name == "businesses" else []
            return type("R", (), {"data": rows})()

    class Db:
        def table(self, name: str) -> Q: return Q(name)

    monkeypatch.setattr(outreach, "load_do_not_contact", no_dnc)
    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    report = await outreach.run_outreach(db=Db(), llm=FakeLlm(BAD_ACCENT, BAD_ACCENT))  # type: ignore[arg-type]
    assert report.drafted == ["dahlia-shop"]
    assert inserted[0]["payload"]["accent_warnings"] == ["pret → prêt", "a tester → à tester"]

    inserted.clear()
    await outreach.run_outreach(db=Db(), llm=FakeLlm(GOOD_BODY))  # type: ignore[arg-type]
    assert inserted[0]["payload"]["accent_warnings"] == []
    assert json.dumps(inserted[0]["payload"])  # sérialisable


_ = (LlmResult, LlmUsage)


async def test_accent_only_draft_kept_when_correction_breaks_another_rule() -> None:
    """Essai réel (étape 31) : la correction des accents dépassait parfois 2 SMS ; la 1re version reste disponible."""
    body, _, warnings = await draft_body_with_warnings(make_prospect(), FakeLlm(BAD_ACCENT, BAD_LINK), PROFILE)
    assert body == BAD_ACCENT and warnings == ["pret → prêt", "a tester → à tester"]


async def test_accent_only_draft_kept_when_correction_call_fails() -> None:
    from core.llm import LlmError

    body, _, warnings = await draft_body_with_warnings(make_prospect(), FakeLlm(BAD_ACCENT, LlmError("quota")), PROFILE)
    assert body == BAD_ACCENT and warnings == ["pret → prêt", "a tester → à tester"]
