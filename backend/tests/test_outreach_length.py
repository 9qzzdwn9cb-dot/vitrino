"""Marge sur la longueur du corps : le LLM reçoit un budget plus serré que le vrai."""

from __future__ import annotations

import json
from typing import Any

from agents.outreach import (
    PROMPT_MARGIN,
    Prospect,
    announced_budget,
    draft_body,
    message_parts,
)
from core.agents import AgentProfile
from core.llm import LlmResult, LlmUsage
from core.sms import septets

PROFILE = AgentProfile(name="OUTREACH", display_name="Outreach")


class FakeLlm:
    def __init__(self, *bodies: str) -> None:
        self._bodies = list(bodies)
        self.calls: list[dict[str, Any]] = []

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        self.calls.append(kwargs)
        return LlmResult(text=json.dumps({"body": self._bodies.pop(0)}), usage=LlmUsage("fake", 10, 10, 0))


def prospect() -> Prospect:
    return Prospect(business_id="b1", slug="dahlia-shop", name="Dahlia Shop", niche="fleuriste", city="Lyon",
                    phone="+33612345678", siren="123456789", rating=4.8, review_count=104,
                    old_website_url=None, audit_score=None)


def body_of(length: int) -> str:
    start = "Bonjour Dahlia Shop, nous avons préparé un site pour vous. "
    return (start + "a" * length)[:length]


def test_announced_budget_is_lower_but_never_under_minimum() -> None:
    assert announced_budget(167) == 167 - PROMPT_MARGIN
    assert announced_budget(65) == 60


async def test_prompt_and_schema_announce_reduced_budget() -> None:
    _, _, budget = message_parts(prospect())
    llm = FakeLlm(body_of(budget - PROMPT_MARGIN))
    await draft_body(prospect(), llm, PROFILE)
    call = llm.calls[0]
    announced = budget - PROMPT_MARGIN
    assert f"{announced} caractères maximum" in call["system"]
    assert f"{budget} caractères maximum" not in call["system"]
    assert call["json_schema"]["properties"]["body"]["maxLength"] == announced


async def test_body_between_announced_and_real_budget_is_accepted_first_try() -> None:
    _, _, budget = message_parts(prospect())
    body = "Bonjour Dahlia Shop, nous avons préparé un site pour vous. " + "a" * 200
    body = body[: budget - 3]
    assert budget - PROMPT_MARGIN < septets(body) <= budget
    llm = FakeLlm(body)
    result, _ = await draft_body(prospect(), llm, PROFILE)
    assert result == body and len(llm.calls) == 1


async def test_overflow_feedback_is_quantified() -> None:
    _, _, budget = message_parts(prospect())
    too_long = "Bonjour Dahlia Shop, nous avons préparé un site pour vous. " + "a" * 200
    too_long = too_long[: budget + 5]
    good = too_long[: budget - PROMPT_MARGIN]
    llm = FakeLlm(too_long, good)
    result, _ = await draft_body(prospect(), llm, PROFILE)
    assert result == good
    assert "trop long" in llm.calls[1]["prompt"]
    assert "Raccourcis d'au moins 15 caractères" in llm.calls[1]["prompt"]  # excédent 5 + 10
