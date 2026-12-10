"""Accroches variées du SMS de premier contact : familles de métiers, angles stables, prompt, payload."""

from __future__ import annotations

import json
from typing import Any

import pytest

import agents.outreach as outreach
from agents.outreach import ANGLES, Family, Prospect, build_prompt, niche_family, pick_angle
from core.agents import AgentProfile
from core.llm import LlmResult, LlmUsage


def prospect(**overrides: Any) -> Prospect:
    data: dict[str, Any] = dict(business_id="b1", slug="dahlia-shop", name="Dahlia Shop", niche="fleuriste",
                                city="Lyon", phone="+33612345678", siren="123456789", rating=4.0, review_count=10,
                                old_website_url=None, audit_score=None)
    data.update(overrides)
    return Prospect(**data)


@pytest.mark.parametrize(("niche", "family"), [
    ("Plombier", Family.ARTISAN), ("électricien", Family.ARTISAN), ("Maçon", Family.ARTISAN),
    ("Salon de coiffure", Family.BEAUTE), ("barbier", Family.BEAUTE), ("Institut de beauté", Family.BEAUTE),
    ("Ostéopathe", Family.PRATICIEN), ("kinésithérapeute", Family.PRATICIEN),
    ("Boulangerie-pâtisserie", Family.BOUCHE), ("fleuriste", Family.BOUCHE), ("Caviste", Family.BOUCHE),
    ("Restaurant", Family.RESTAURANT), ("bar", Family.RESTAURANT), ("Salon de thé", Family.RESTAURANT),
    ("Crêperie", Family.RESTAURANT), ("garage automobile", Family.DEFAULT), ("", Family.DEFAULT),
])
def test_niche_family(niche: str, family: Family) -> None:
    assert niche_family(niche) is family


def test_bar_is_not_barbier_and_salon_alone_is_default() -> None:
    assert niche_family("barbier") is Family.BEAUTE
    assert niche_family("salon") is Family.DEFAULT


def test_pick_angle_is_stable() -> None:
    p = prospect(niche="plombier")
    assert pick_angle(p) == pick_angle(prospect(niche="plombier"))


def test_pick_angle_spreads_over_angles() -> None:
    ids = {pick_angle(prospect(business_id=f"id-{i}", niche="plombier")).id for i in range(20)}
    assert len(ids) >= 2


def test_every_family_has_three_or_more_angles_with_unique_ids() -> None:
    for angles in ANGLES.values():
        ids = [a.id for a in angles]
        assert len(ids) == len(set(ids)) and len(angles) >= 3


def _all_ids(**overrides: Any) -> set[str]:
    return {pick_angle(prospect(business_id=f"id-{i}", **overrides)).id for i in range(200)}


def test_slow_site_angle_requires_old_site_and_low_score() -> None:
    assert "site-lent" in _all_ids(old_website_url="https://x.fr", audit_score=20)
    assert "site-lent" not in _all_ids(old_website_url=None, audit_score=20)
    assert "site-lent" not in _all_ids(old_website_url="https://x.fr", audit_score=35)
    assert "site-lent" not in _all_ids(old_website_url="https://x.fr", audit_score=None)


def test_rating_angle_requires_good_rating_and_enough_reviews() -> None:
    assert "bonne-note" in _all_ids(rating=4.7, review_count=50)
    assert "bonne-note" not in _all_ids(rating=4.4, review_count=50)
    assert "bonne-note" not in _all_ids(rating=4.8, review_count=19)
    assert "bonne-note" not in _all_ids(rating=None, review_count=0)


def test_prompt_contains_the_angle() -> None:
    p = prospect(niche="restaurant")
    prompt = build_prompt(p)
    assert "Angle à utiliser pour expliquer pourquoi vous écrivez : " + pick_angle(p).text in prompt


async def test_task_payload_contains_angle(monkeypatch: pytest.MonkeyPatch) -> None:
    from core.dnc import DoNotContact

    inserted: list[dict[str, Any]] = []
    biz = {"id": "b1", "slug": "dahlia-shop", "name": "Dahlia Shop", "niche": "fleuriste", "phone": "+33612345678",
           "siret": "12345678900011", "old_website_url": None, "audit_score": None, "siret_status": "VERIFIED",
           "raw_data": {"city": "Lyon", "rating": 4.8, "review_count": 104}}

    class Q:
        def __init__(self, name: str) -> None:
            self.name, self.start = name, 0
        def select(self, *_: Any) -> "Q": return self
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
            data = [biz] if self.name == "businesses" and self.start == 0 else []
            return type("R", (), {"data": data})()

    class Db:
        def table(self, name: str) -> Q: return Q(name)

    class Llm:
        async def generate_json(self, **_: Any) -> LlmResult:
            body = "Bonjour, j'ai préparé un site pour votre commerce, visible au lien ci-dessous. Essai gratuit une semaine."
            return LlmResult(text=json.dumps({"body": body}), usage=LlmUsage("fake", 10, 10, 0))

    async def profile(*_: Any) -> Any:
        return AgentProfile(name="OUTREACH", display_name="Outreach")

    async def no_dnc(*_: Any, **__: Any) -> Any:
        return DoNotContact()

    monkeypatch.setattr(outreach, "load_do_not_contact", no_dnc)
    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    report = await outreach.run_outreach(db=Db(), llm=Llm())  # type: ignore[arg-type]
    assert report.drafted == ["dahlia-shop"]
    payload = inserted[0]["payload"]
    assert payload["angle"] == pick_angle(prospect(niche="fleuriste", rating=4.8, review_count=104)).id
    assert payload["channel"] == "SMS" and payload["message"]



def test_missing_site_angles_only_without_site() -> None:
    """Relecture : « il manque un site » ne doit jamais être dit à un commerce qui a déjà un site."""
    from agents.outreach import ANGLES, applicable_angles

    niche_of = {Family.ARTISAN: "plombier", Family.BEAUTE: "coiffeur", Family.PRATICIEN: "osteopathe",
                Family.BOUCHE: "boulangerie", Family.RESTAURANT: "restaurant", Family.DEFAULT: "librairie"}
    for family, angles in ANGLES.items():
        no_site_ids = {a.id for a in angles if a.id.endswith(("-vitrine", "-acces"))}
        if not no_site_ids:  # famille sans angle « il manque un site »
            continue
        with_site = prospect(niche=niche_of[family], old_website_url="https://ancien.fr", audit_score=80)
        without = prospect(niche=niche_of[family], old_website_url=None, audit_score=None)
        assert not no_site_ids & {a.id for a in applicable_angles(with_site)}
        assert no_site_ids <= {a.id for a in applicable_angles(without)}
