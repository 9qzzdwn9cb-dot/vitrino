"""Choix des avis affichés depuis le QG (PUT /businesses/{slug}/reviews) et section testimonials."""

from __future__ import annotations

from typing import Any

import pytest

from core.layout import ensure_testimonials_section
from core.reviews import selectable_review
from schemas.raw_business import RawReview
from schemas.site_config import SiteConfig
from tests.test_concierge import BIZ_ID, FakeRepo, api, configure_secret, make_config  # noqa: F401
from tests.test_concierge_layout import CAT, GAL, HDR, HERO, PRA, TES, v2_config

HEADERS = {"X-Vitro-Admin": "alex@vitro.test"}
REVIEWS = [
    {"author": "Bruno", "text": "Les meilleurs croissants du quartier, vraiment.", "rating": 5},
    {"author": "Chloé", "text": "Trop court", "rating": 5},                                   # 1 : trop court
    {"author": "Denis", "text": "Attente beaucoup trop longue le dimanche matin.", "rating": 2},  # 2 : mauvaise note
    {"author": "Emma", "text": "Accueil chaleureux et baguette toujours croustillante.", "rating": None},
    {"author": "Farid", "text": "Une très bonne adresse, je recommande les yeux fermés.", "rating": 4},
]


def repo_with(cfg: dict[str, Any], reviews: list[dict[str, Any]] | None = None) -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = cfg
    repo.businesses[BIZ_ID]["raw_data"]["reviews"] = REVIEWS if reviews is None else reviews
    return repo


def picks(ids: list[int]) -> list[dict[str, Any]]:
    return [{"id": i, "text": REVIEWS[i]["text"] if 0 <= i < len(REVIEWS) else "x"} for i in ids]


async def put(client: Any, ids: list[int], slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/reviews", json={"reviews": picks(ids)}, headers=HEADERS)


def types(cfg: dict[str, Any]) -> list[str]:
    return [s["type"] for s in cfg["sections"]]


def test_selectable_rule() -> None:
    ok = [selectable_review(RawReview(**r)) for r in REVIEWS]
    assert ok == [True, False, False, True, True]
    assert not selectable_review(RawReview(author="A" * 81, text="x" * 30))
    assert not selectable_review(RawReview(author="A", text="x" * 601))


async def test_route_sets_reviews_verbatim_in_order() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with(v2_config()), revalidated=reval) as (client, repo, *_):
        resp = await put(client, [4, 0])
        assert resp.status_code == 200 and set(resp.json()) == {"ok", "versionId", "revalidated"}
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["socialProof"]["featuredReviews"] == [
            {"author": "Farid", "text": REVIEWS[4]["text"]}, {"author": "Bruno", "text": REVIEWS[0]["text"]}]
        version = repo.versions[resp.json()["versionId"]]
        assert (version["note"], version["created_by"]) == ("Avis affichés (QG)", "alex@vitro.test")
        assert reval == [("dupont", None)]
        SiteConfig.model_validate(saved)


async def test_none_removes_section_then_some_adds_it_back() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        assert (await put(client, [])).status_code == 200
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["socialProof"]["featuredReviews"] == [] and "testimonials" not in types(saved)
        SiteConfig.model_validate(saved)
        assert (await put(client, [3])).status_code == 200
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert "testimonials" in types(saved) and types(saved)[-1] == "practical_info"
        SiteConfig.model_validate(saved)


@pytest.mark.parametrize("ids", [[1], [2], [5], [0, 0], [0, 3, 4, 0], list(range(7))])
async def test_refused_ids_write_nothing(ids: list[int]) -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        before = repo.businesses[BIZ_ID]["site_config"]["socialProof"]["featuredReviews"]
        resp = await put(client, ids)
        assert resp.status_code == (409 if ids == [5] else 422) and not repo.versions  # 5 : hors liste = avis changés
        assert repo.businesses[BIZ_ID]["site_config"]["socialProof"]["featuredReviews"] == before


@pytest.mark.parametrize("body", [{"reviews": [{"id": "0", "text": "a"}]}, {"reviews": [{"id": -1, "text": "a"}]},
                                  {"reviews": [{"id": 50, "text": "a"}]}, {}, {"reviews": [{"id": 0}]},
                                  {"reviews": [], "extra": 1}])
async def test_invalid_body_is_422(body: Any) -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        resp = await client.put("/businesses/dupont/reviews", json=body, headers=HEADERS)
        assert resp.status_code == 422 and not repo.versions


async def test_v1_site_keeps_working_without_sections() -> None:
    async with api(repo=repo_with(make_config())) as (client, repo, *_):
        assert (await put(client, [0])).status_code == 200
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["socialProof"]["featuredReviews"] == [{"author": "Bruno", "text": REVIEWS[0]["text"]}]
        assert "sections" not in saved or not saved["sections"]


async def test_changed_reviews_are_409_and_write_nothing() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        body = {"reviews": [{"id": 0, "text": "Un autre texte que celui de raw_data, plus long."}]}
        resp = await client.put("/businesses/dupont/reviews", json=body, headers=HEADERS)
        assert resp.status_code == 409 and "rechargez" in resp.text and not repo.versions


async def test_broken_raw_data_still_allows_removing_all() -> None:
    async with api(repo=repo_with(v2_config(), reviews=[{"author": "A", "text": "x" * 30, "rating": 9}])) as (
            client, repo, *_):
        assert (await put(client, [0])).status_code == 409
        assert (await put(client, [])).status_code == 200
        assert "testimonials" not in types(repo.businesses[BIZ_ID]["site_config"])


async def test_max_sections_is_a_clear_refusal() -> None:
    cfg = v2_config(HDR, HERO, CAT, GAL, PRA)
    cfg["socialProof"]["featuredReviews"] = []
    async with api(repo=repo_with(cfg)) as (client, repo, *_):
        import core.layout as layout

        original = layout.MAX_SECTIONS
        layout.MAX_SECTIONS = 5
        try:
            resp = await put(client, [0])
        finally:
            layout.MAX_SECTIONS = original
        assert resp.status_code == 422 and "maximum de sections" in resp.text and not repo.versions


async def test_no_google_reviews_and_unknown_business() -> None:
    async with api(repo=repo_with(v2_config(), reviews=[])) as (client, repo, *_):
        assert (await put(client, [0])).status_code == 409
        assert (await put(client, [], slug="inconnu")).status_code == 404
        client.headers.pop("Authorization")
        assert (await put(client, [])).status_code == 401


def test_ensure_testimonials_position() -> None:
    cfg = v2_config(HDR, HERO, CAT, GAL, PRA)
    cfg["socialProof"]["reviewCount"] = 120  # beaucoup d'avis : juste après l'accueil
    assert ensure_testimonials_section(cfg, "dupont")
    assert types(cfg)[:3] == ["header", "hero", "testimonials"]
    assert not ensure_testimonials_section(cfg, "dupont")  # déjà là
    cfg = v2_config(HDR, HERO, CAT, GAL, PRA)
    cfg["socialProof"]["reviewCount"] = 10
    assert ensure_testimonials_section(cfg, "dupont") and types(cfg)[-2:] == ["testimonials", "practical_info"]
    SiteConfig.model_validate(cfg)
    cfg = v2_config(HDR, HERO, CAT, GAL, TES, PRA)
    cfg["socialProof"]["featuredReviews"] = []
    assert not ensure_testimonials_section(cfg, "dupont")
