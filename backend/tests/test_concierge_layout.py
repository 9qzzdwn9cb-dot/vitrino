"""Concierge : opérations de mise en page (archétype, sections) et route PUT /businesses/{slug}/layout."""

from __future__ import annotations

import copy
from typing import Any

import pytest

from agents.concierge import apply_layout, apply_stored_operations, build_system_prompt
from core.agents import AgentProfile
from schemas.site_config import SiteConfig
from tests.test_concierge import (
    BIZ_ID,
    FakeRepo,
    api,
    build,
    configure_secret,  # noqa: F401  (fixture autouse : secret du QG)
    make_config,
    ops_reply,
    propose,
)

IMG = "https://test.supabase.co/storage/v1/object/public/site-media/b/{}.webp"
HDR = {"type": "header", "variant": "minimal-sticky"}
HERO = {"type": "hero", "variant": "split-image"}
CAT = {"type": "catalog", "variant": "price-list"}
GAL = {"type": "gallery", "variant": "masonry-grid"}
TES = {"type": "testimonials", "variant": "cards-grid"}
PRA = {"type": "practical_info", "variant": "standard"}


def v2_config(*sections: dict[str, str], photos: int = 3) -> dict[str, Any]:
    cfg = make_config()
    cfg["gallery"] = [{"url": IMG.format(f"g{i}"), "alt": f"Photo {i}"} for i in range(photos)]
    cfg["archetype"] = "artisanal-warm"
    cfg["sections"] = list(sections) or [HDR, HERO, CAT, GAL, TES, PRA]
    SiteConfig.model_validate(cfg)
    return cfg


def run(*ops: dict[str, Any], config: dict[str, Any] | None = None):  # type: ignore[no-untyped-def]
    return build(*ops, config=config or v2_config())


def kinds(cfg: dict[str, Any]) -> list[str]:
    return [s["type"] for s in cfg["sections"]]


def replay(cfg: dict[str, Any], built: Any) -> dict[str, Any]:
    return apply_stored_operations(cfg, built.operations, built.photos).model_dump(mode="json")


# --- opérations -------------------------------------------------------------------------------------------------


def test_set_archetype_is_a_single_change_and_valid() -> None:
    built = run({"op": "SET_ARCHETYPE", "archetype": "bold-craft"})
    assert not built.fixable_errors and not built.rejected
    assert built.changes[0]["before"] == "artisanal-warm" and built.changes[0]["after"] == "bold-craft"
    assert replay(v2_config(), built)["archetype"] == "bold-craft"
    assert run({"op": "SET_ARCHETYPE", "archetype": "inconnu"}).fixable_errors


def test_set_archetype_on_v1_site_only_sets_the_archetype() -> None:
    built = run({"op": "SET_ARCHETYPE", "archetype": "modern-bistro"}, config=make_config())
    assert replay(make_config(), built)["archetype"] == "modern-bistro"


def test_move_section_up_down_and_position() -> None:
    cfg = v2_config()
    assert kinds(replay(cfg, run({"op": "MOVE_SECTION", "sectionType": "testimonials", "direction": "up"}))) == [
        "header", "hero", "catalog", "testimonials", "gallery", "practical_info"]
    moved = replay(cfg, run({"op": "MOVE_SECTION", "sectionType": "testimonials", "position": 2}))
    assert kinds(moved)[2] == "testimonials"
    down = run({"op": "MOVE_SECTION", "sectionType": "practical_info", "direction": "down"})
    assert "position 6" in down.fixable_errors[0] or "impossible" in down.fixable_errors[0]


@pytest.mark.parametrize("op", [
    {"op": "MOVE_SECTION", "sectionType": "hero", "direction": "down"},
    {"op": "MOVE_SECTION", "sectionType": "header", "direction": "down"},
    {"op": "MOVE_SECTION", "sectionType": "catalog", "position": 1},  # avant le hero
    {"op": "MOVE_SECTION", "sectionType": "catalog"},  # ni direction ni position
    {"op": "MOVE_SECTION", "sectionType": "catalog", "direction": "up", "position": 3},
])
def test_move_section_refusals(op: dict[str, Any]) -> None:
    assert run(op).fixable_errors


def test_remove_section() -> None:
    assert kinds(replay(v2_config(), run({"op": "REMOVE_SECTION", "sectionType": "gallery"}))) == [
        "header", "hero", "catalog", "testimonials", "practical_info"]
    assert "header" not in kinds(replay(v2_config(), run({"op": "REMOVE_SECTION", "sectionType": "header"})))
    for required in ("hero", "catalog", "practical_info"):
        built = run({"op": "REMOVE_SECTION", "sectionType": required})
        assert "obligatoire" in built.fixable_errors[0]
    assert "pas dans la mise en page" in run({"op": "REMOVE_SECTION", "sectionType": "gallery"},
                                              {"op": "REMOVE_SECTION", "sectionType": "gallery"}).fixable_errors[0]


def test_add_section_default_variant_and_position() -> None:
    cfg = v2_config(HERO, CAT, PRA)
    out = replay(cfg, run({"op": "ADD_SECTION", "sectionType": "gallery"}, config=cfg))
    assert out["sections"][2] == GAL  # juste après le catalogue
    out = replay(cfg, run({"op": "ADD_SECTION", "sectionType": "testimonials", "variant": "carousel"}, config=cfg))
    assert out["sections"][1] == {"type": "testimonials", "variant": "carousel"}  # 87 avis > 80 : après le hero
    out = replay(cfg, run({"op": "ADD_SECTION", "sectionType": "header"}, config=cfg))
    assert out["sections"][0] == HDR
    cfg["socialProof"]["reviewCount"] = 20
    out = replay(cfg, run({"op": "ADD_SECTION", "sectionType": "testimonials"}, config=cfg))
    assert kinds(out) == ["hero", "catalog", "testimonials", "practical_info"]


def test_add_section_refusals_with_clear_messages() -> None:
    few_photos = v2_config(HERO, CAT, PRA, photos=2)
    assert "3 photos" in run({"op": "ADD_SECTION", "sectionType": "gallery"}, config=few_photos).fixable_errors[0]
    no_reviews = v2_config(HERO, CAT, PRA)
    no_reviews["socialProof"]["featuredReviews"] = []
    assert "aucun avis" in run({"op": "ADD_SECTION", "sectionType": "testimonials"}, config=no_reviews).fixable_errors[0]
    assert "déjà dans la page" in run({"op": "ADD_SECTION", "sectionType": "gallery"}).fixable_errors[0]
    assert "obligatoire" in run({"op": "ADD_SECTION", "sectionType": "hero"}).fixable_errors[0]
    assert "inconnue" in run({"op": "ADD_SECTION", "sectionType": "header", "variant": "zzz"},
                             config=v2_config(HERO, CAT, PRA)).fixable_errors[0]
    cfg = v2_config(HERO, CAT, PRA)  # 3 photos : pas d'avant/après (4 minimum)
    assert "4 photos" in run({"op": "ADD_SECTION", "sectionType": "gallery", "variant": "before-after"},
                             config=cfg).fixable_errors[0]


def test_set_section_variant() -> None:
    out = replay(v2_config(), run({"op": "SET_SECTION_VARIANT", "sectionType": "gallery", "variant": "carousel-swipe"}))
    assert out["sections"][3]["variant"] == "carousel-swipe"
    assert "inconnue" in run({"op": "SET_SECTION_VARIANT", "sectionType": "gallery",
                              "variant": "carousel"}).fixable_errors[0]
    assert run({"op": "SET_SECTION_VARIANT", "sectionType": "gallery", "variant": "before-after"}).fixable_errors
    assert run({"op": "SET_SECTION_VARIANT", "sectionType": "catalog", "variant": "photo-cards"}).fixable_errors
    fallback = v2_config()
    fallback["hero"]["heroImage"] = "https://images.unsplash.com/photo-1?w=1600"
    assert "vraie photo" in run({"op": "SET_SECTION_VARIANT", "sectionType": "hero", "variant": "full-bleed-overlay"},
                                config=fallback).fixable_errors[0]
    ok = replay(fallback, run({"op": "SET_SECTION_VARIANT", "sectionType": "hero", "variant": "compact-typographic"},
                              config=fallback))
    assert ok["sections"][1]["variant"] == "compact-typographic"


def test_v1_site_refuses_section_operations() -> None:
    for op in ({"op": "REMOVE_SECTION", "sectionType": "gallery"},
               {"op": "ADD_SECTION", "sectionType": "header"},
               {"op": "MOVE_SECTION", "sectionType": "catalog", "direction": "up"},
               {"op": "SET_SECTION_VARIANT", "sectionType": "hero", "variant": "split-image"}):
        built = run(op, config=make_config())
        assert "ancienne mise en page" in built.fixable_errors[0]


def test_internal_operation_cannot_be_requested_by_the_llm() -> None:
    assert run({"op": "RECONCILE_SECTIONS"}).rejected


# --- réconciliation après changement de contenu --------------------------------------------------------------------


def test_removing_reviews_removes_testimonials_and_reports_it() -> None:
    cfg = v2_config()
    built = run({"op": "REMOVE_REVIEW", "index": 0}, {"op": "REMOVE_REVIEW", "index": 0}, config=cfg)
    assert not built.fixable_errors
    assert [c["op"] for c in built.changes] == ["REMOVE_REVIEW", "REMOVE_REVIEW", "RECONCILE_SECTIONS"]
    assert "Témoignages retirés" in built.changes[-1]["after"]
    assert [c["index"] for c in built.changes] == [0, 1, 2]  # une modification = un index
    out = replay(cfg, built)
    assert "testimonials" not in kinds(out)


def test_shrinking_gallery_removes_it_and_a_later_valid_op_still_works() -> None:
    cfg = v2_config()
    built = run({"op": "SET_GALLERY", "photoIds": [1]}, {"op": "SET_HEADLINE", "value": "Pain frais"}, config=cfg)
    assert not built.fixable_errors
    assert [c["op"] for c in built.changes] == ["SET_GALLERY", "RECONCILE_SECTIONS", "SET_HEADLINE"]
    out = replay(cfg, built)
    assert "gallery" not in kinds(out) and out["hero"]["headline"] == "Pain frais"


def test_v1_content_edit_adds_no_reconcile_operation() -> None:
    built = run({"op": "REMOVE_REVIEW", "index": 0}, config=make_config())
    assert [c["op"] for c in built.changes] == ["REMOVE_REVIEW"]


def test_system_prompt_describes_layout_operations() -> None:
    prompt = build_system_prompt(AgentProfile(name="CONCIERGE", display_name="C", instructions=""))
    for token in ("SET_ARCHETYPE", "MOVE_SECTION", "REMOVE_SECTION", "ADD_SECTION", "SET_SECTION_VARIANT"):
        assert token in prompt


async def test_proposal_marks_archetype_change_as_founder_only_and_prompt_shows_layout() -> None:
    async with api(ops_reply({"op": "SET_ARCHETYPE", "archetype": "bold-craft"}),
                   ops_reply({"op": "SET_HEADLINE", "value": "Pain frais"})) as (client, repo, _, llm, _):
        repo.businesses[BIZ_ID]["site_config"] = v2_config()
        resp = await propose(client, "Plus de style artisan")
        assert resp.status_code == 200
        task = next(iter(repo.tasks.values()))
        assert task["status"] == "PENDING_APPROVAL" and task["payload"]["founder_only"] is True
        assert '"mise_en_page"' in llm.calls[0]["prompt"]
        await propose(client, "Change le titre")
        assert [t["payload"]["founder_only"] for t in repo.tasks.values()] == [True, False]


# --- route PUT /businesses/{slug}/layout ---------------------------------------------------------------------------

BODY = {"archetype": "editorial-chic", "accentColor": "#AA5500",
        "sections": [HDR, HERO, CAT, GAL, TES, PRA]}


async def put(client: Any, body: dict[str, Any], slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/layout", json=body, headers={"X-Vitro-Admin": "alex@vitro.test"})


def repo_with_site() -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = v2_config()
    return repo


async def test_layout_route_writes_version_and_revalidates() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with_site(), revalidated=reval) as (client, repo, *_):
        pending = await repo.create_task({"business_id": BIZ_ID, "agent_name": "CONCIERGE",
                                          "action_type": "EDIT_SITE", "status": "PENDING_APPROVAL", "payload": {}})
        resp = await put(client, BODY)
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is True and data["revalidated"] is True and data["versionId"] in repo.versions
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["archetype"] == "editorial-chic" and saved["accentColor"] == "#AA5500"
        assert saved["hero"] == v2_config()["hero"]  # le reste du site est intact
        version = repo.versions[data["versionId"]]
        assert (version["source"], version["note"], version["created_by"]) == ("EDIT", "Mise en page (QG)", "alex@vitro.test")
        assert version["site_config"] == saved
        assert repo.tasks[pending["id"]]["status"] == "REJECTED"  # base obsolète
        assert reval == [("dupont", None)]
        SiteConfig.model_validate(saved)


async def test_layout_route_null_accent_clears_it() -> None:
    async with api(repo=repo_with_site()) as (client, repo, *_):
        assert (await put(client, {**BODY, "accentColor": None})).status_code == 200
        assert repo.businesses[BIZ_ID]["site_config"]["accentColor"] is None


async def test_layout_route_reports_unrevalidated_site() -> None:
    async with api(repo=repo_with_site()) as (client, *_):
        # revalidate factice : toujours True ; ici on vérifie seulement la forme de la réponse
        assert set((await put(client, BODY)).json()) == {"ok", "versionId", "revalidated"}


async def test_layout_route_invalid_layout_is_422_in_french_and_nothing_written() -> None:
    async with api(repo=repo_with_site()) as (client, repo, *_):
        before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
        bad = {**BODY, "sections": [HERO, CAT, {"type": "gallery", "variant": "before-after"}, PRA]}
        resp = await put(client, bad)
        assert resp.status_code == 422 and "Mise en page invalide" in resp.json()["detail"]
        assert "avant" in resp.json()["detail"] or "before-after" in resp.json()["detail"]
        no_hero = await put(client, {**BODY, "sections": [CAT, PRA]})
        assert no_hero.status_code == 422 and "obligatoire" in no_hero.json()["detail"]
        assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions


@pytest.mark.parametrize("body", [
    {**BODY, "archetype": "inconnu"},
    {**BODY, "accentColor": "rouge"},
    {**BODY, "extra": 1},
    {**BODY, "sections": [{"type": "hero", "variant": "zzz"}]},
    {"archetype": "bold-craft"},
])
async def test_layout_route_malformed_body_is_422(body: dict[str, Any]) -> None:
    async with api(repo=repo_with_site()) as (client, *_):
        assert (await put(client, body)).status_code == 422


async def test_layout_route_404_409_and_auth() -> None:
    async with api(repo=repo_with_site()) as (client, repo, *_):
        assert (await put(client, BODY, slug="inconnu")).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = None
        assert (await put(client, BODY)).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = v2_config()
        repo.businesses[BIZ_ID]["status"] = "CHURNED"
        resp = await put(client, BODY)
        assert resp.status_code == 409 and "CHURNED" in resp.json()["detail"]
        assert not repo.versions
        client.headers.pop("Authorization")
        assert (await put(client, BODY)).status_code == 401


async def test_layout_route_upgrades_a_v1_site_to_v2() -> None:
    async with api() as (client, repo, *_):  # make_config() : site v1 (1 photo en galerie)
        body = {**BODY, "sections": [HDR, HERO, CAT, TES, PRA]}
        assert (await put(client, body)).status_code == 200
        assert repo.businesses[BIZ_ID]["site_config"]["archetype"] == "editorial-chic"


async def test_apply_layout_survives_version_failure() -> None:
    repo = repo_with_site()
    repo.fail_version = True
    calls: list[str] = []

    async def reval(slug: str, domain: str | None) -> bool:
        calls.append(slug)
        return False

    result = await apply_layout(repo, await repo.get_business("dupont") or {}, "bold-craft", None,
                                [HERO, CAT, PRA], admin=None, revalidate=reval)  # type: ignore[arg-type]
    assert result.version_id is None and result.revalidated is False and calls == ["dupont"]
    assert repo.businesses[BIZ_ID]["site_config"]["archetype"] == "bold-craft"


# --- garde-fous ajoutés après relecture --------------------------------------------------------------------------


async def test_require_v1_skips_site_already_in_v2_without_writing() -> None:
    from agents.concierge import ConciergeError

    repo = repo_with_site()  # déjà v2
    stale_row = {**repo.businesses[BIZ_ID], "site_config": make_config()}  # ligne lue avant : encore v1
    before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
    with pytest.raises(ConciergeError, match="déjà en v2"):
        await apply_layout(repo, stale_row, "bold-craft", None, [HERO, CAT, PRA], admin=None, require_v1=True)
    assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions
    v1 = FakeRepo()
    row = await v1.get_business("dupont")
    await apply_layout(v1, row or {}, "bold-craft", None, [HERO, CAT, PRA], admin=None, require_v1=True,
                       revalidate=lambda s, d: _true())
    assert v1.businesses[BIZ_ID]["site_config"]["archetype"] == "bold-craft"


async def _true() -> bool:
    return True


def test_reconcile_switches_image_hero_to_typographic_when_photo_is_an_illustration() -> None:
    from agents.copywriter import keep_existing_layout
    from core.layout import reconcile_sections

    cfg = v2_config(HERO, CAT, PRA)
    cfg["hero"]["heroImage"] = "https://images.unsplash.com/photo-1?w=1600"
    out, messages = reconcile_sections(cfg)
    assert out["sections"][0]["variant"] == "compact-typographic" and "illustration" in messages[0]
    ok, none = reconcile_sections(v2_config(HERO, CAT, PRA))
    assert none == [] and ok["sections"][0] == HERO
    new = SiteConfig.model_validate(cfg)  # régénération : nouveau contenu avec image de secours
    kept = keep_existing_layout(new, v2_config(HERO, CAT, PRA))
    assert kept.sections and kept.sections[0].variant == "compact-typographic"


def test_validation_messages_have_no_value_error_prefix() -> None:
    built = run({"op": "REMOVE_SECTION", "sectionType": "hero"}, {"op": "SET_FONT", "fontStyle": "bold"})
    assert built.fixable_errors and all("Value error" not in e for e in built.fixable_errors)
    from agents.concierge import _fmt_errors

    try:
        SiteConfig.model_validate({**v2_config(), "sections": [CAT, PRA]})
    except Exception as exc:  # noqa: BLE001
        assert "Value error" not in _fmt_errors(exc) and "obligatoire" in _fmt_errors(exc)  # type: ignore[arg-type]


async def test_founder_only_operations_are_never_applied_without_pending_approval() -> None:
    from agents.concierge import FOUNDER_ONLY_OPS

    assert FOUNDER_ONLY_OPS == {"SET_ARCHETYPE"}
    async with api(ops_reply({"op": "SET_ARCHETYPE", "archetype": "bold-craft"})) as (client, repo, *_):
        repo.businesses[BIZ_ID]["site_config"] = v2_config()
        before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
        assert (await propose(client, "Style artisan")).status_code == 200
        task = next(iter(repo.tasks.values()))
        assert task["status"] == "PENDING_APPROVAL" and task["payload"]["founder_only"] is True
        assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions  # la proposition n'écrit rien
        for status in ("EXECUTED", "REJECTED"):  # seule une tâche en attente s'applique
            task["status"] = status
            resp = await client.post(f"/edits/{task['id']}/apply")
            assert resp.status_code == 409
        assert repo.businesses[BIZ_ID]["site_config"] == before
