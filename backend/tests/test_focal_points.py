"""Point focal des photos : contrat SiteConfig, route PUT /businesses/{slug}/focal-points, conservation."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from pydantic import ValidationError

from agents.copywriter import keep_existing_layout
from schemas.site_config import SiteConfig
from tests.test_concierge import BIZ_ID, HERO, FakeRepo, api, build, configure_secret, make_config  # noqa: F401
from tests.test_concierge_layout import IMG, v2_config

G0 = IMG.format("g0")
G1 = IMG.format("g1")
ADMIN = {"X-Vitro-Admin": "alex@vitro.test"}


def cfg_with(points: dict[str, Any] | None) -> dict[str, Any]:
    cfg = v2_config()
    cfg["servicesOrMenu"][0]["image"] = IMG.format("p0")
    if points is not None:
        cfg["focalPoints"] = points
    return cfg


def test_valid_points_kept_for_hero_gallery_and_catalog() -> None:
    pts = {HERO: {"x": 0, "y": 100}, G0: {"x": 30, "y": 20}, IMG.format("p0"): {"x": 50, "y": 50}}
    assert SiteConfig.model_validate(cfg_with(pts)).model_dump(mode="json")["focalPoints"] == pts


@pytest.mark.parametrize("point", [
    {"x": -1, "y": 0}, {"x": 0, "y": 101}, {"x": 30.0, "y": 20}, {"x": 30, "y": 20.5}, {"x": "30", "y": 20},
    {"x": 30}, {"x": 30, "y": 20, "z": 1},
])
def test_invalid_points_refused(point: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_with({HERO: point}))


def test_non_https_key_refused() -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_with({"http://x.fr/a.webp": {"x": 1, "y": 1}}))


def test_more_than_45_entries_refused() -> None:
    pts = {f"https://img.example.com/{i}.webp": {"x": 1, "y": 1} for i in range(46)}
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(cfg_with(pts))
    SiteConfig.model_validate(cfg_with({HERO: {"x": 1, "y": 1}}))  # 45 max : le cas normal passe


def test_orphan_keys_are_dropped_silently() -> None:
    cfg = SiteConfig.model_validate(cfg_with({HERO: {"x": 10, "y": 90}, "https://autre.fr/z.webp": {"x": 1, "y": 1}}))
    assert list((cfg.focal_points or {}).keys()) == [HERO]


def test_only_orphans_gives_none_and_key_serialized_as_null() -> None:
    cfg = SiteConfig.model_validate(cfg_with({"https://autre.fr/z.webp": {"x": 1, "y": 1}}))
    assert cfg.focal_points is None
    assert SiteConfig.model_validate(cfg_with({})).focal_points is None
    assert SiteConfig.model_validate(cfg_with(None)).focal_points is None


def test_camel_case_round_trip_strict_and_keys_untouched() -> None:
    cfg = SiteConfig.model_validate(cfg_with({G0: {"x": 30, "y": 20}}))
    dumped = cfg.model_dump(by_alias=True, mode="json")
    assert dumped["focalPoints"] == {G0: {"x": 30, "y": 20}}
    assert "focal_points" not in dumped
    again = SiteConfig.model_validate(dumped, strict=True)
    assert again == cfg
    assert SiteConfig.model_validate_json(cfg.model_dump_json(by_alias=True), strict=True) == cfg


# --- route -------------------------------------------------------------------------------------------------------


async def put(client: Any, body: Any, slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/focal-points", json=body, headers=ADMIN)


def repo_with_site() -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = v2_config()
    return repo


async def test_route_writes_version_and_revalidates() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with_site(), revalidated=reval) as (client, repo, *_):
        resp = await put(client, {"focalPoints": {HERO: {"x": 30, "y": 20}, G1: {"x": 80, "y": 60}}})
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is True and data["revalidated"] is True and data["kept"] == 2
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert saved["focalPoints"] == {HERO: {"x": 30, "y": 20}, G1: {"x": 80, "y": 60}}
        version = repo.versions[data["versionId"]]
        assert (version["source"], version["note"], version["created_by"]) == ("EDIT", "Cadrage des photos", "alex@vitro.test")
        assert version["site_config"] == saved
        assert reval == [("dupont", None)]
        SiteConfig.model_validate(saved, strict=True)


async def test_route_empty_map_recentres_everything() -> None:
    repo = repo_with_site()
    repo.businesses[BIZ_ID]["site_config"]["focalPoints"] = {HERO: {"x": 1, "y": 2}}
    async with api(repo=repo) as (client, repo, *_):
        resp = await put(client, {"focalPoints": {}})
        assert resp.status_code == 200 and resp.json()["kept"] == 0
        assert repo.businesses[BIZ_ID]["site_config"].get("focalPoints") is None


async def test_route_replaces_whole_map() -> None:
    repo = repo_with_site()
    repo.businesses[BIZ_ID]["site_config"]["focalPoints"] = {HERO: {"x": 1, "y": 2}}
    async with api(repo=repo) as (client, repo, *_):
        await put(client, {"focalPoints": {G0: {"x": 5, "y": 6}}})
        assert repo.businesses[BIZ_ID]["site_config"]["focalPoints"] == {G0: {"x": 5, "y": 6}}


async def test_route_unknown_url_is_422_and_nothing_written() -> None:
    async with api(repo=repo_with_site()) as (client, repo, *_):
        before = copy.deepcopy(repo.businesses[BIZ_ID]["site_config"])
        resp = await put(client, {"focalPoints": {"https://autre.fr/z.webp": {"x": 1, "y": 1}}})
        assert resp.status_code == 422 and "photo du site" in resp.json()["detail"]
        assert repo.businesses[BIZ_ID]["site_config"] == before and not repo.versions


@pytest.mark.parametrize("body", [
    {"focalPoints": {HERO: {"x": -1, "y": 5}}},
    {"focalPoints": {HERO: {"x": 5, "y": 101}}},
    {"focalPoints": {HERO: {"x": 5.5, "y": 5}}},
    {"focalPoints": {"http://x.fr/a.webp": {"x": 5, "y": 5}}},
    {"focalPoints": {f"https://i.fr/{i}.webp": {"x": 1, "y": 1} for i in range(46)}},
    {"focalPoints": {}, "extra": 1},
    {},
])
async def test_route_malformed_body_is_422(body: dict[str, Any]) -> None:
    async with api(repo=repo_with_site()) as (client, repo, *_):
        assert (await put(client, body)).status_code == 422
        assert not repo.versions


async def test_route_404_409_and_auth() -> None:
    body = {"focalPoints": {HERO: {"x": 1, "y": 1}}}
    async with api(repo=repo_with_site()) as (client, repo, *_):
        assert (await put(client, body, slug="inconnu")).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = None
        assert (await put(client, body)).status_code == 404
        repo.businesses[BIZ_ID]["site_config"] = v2_config()
        repo.businesses[BIZ_ID]["status"] = "CHURNED"
        assert (await put(client, body)).status_code == 409
        client.headers.pop("Authorization")
        assert (await put(client, body)).status_code == 401


# --- conservation ------------------------------------------------------------------------------------------------


def test_concierge_simple_edit_keeps_focal_points() -> None:
    from agents.concierge import apply_stored_operations

    cfg = cfg_with({HERO: {"x": 30, "y": 20}, G0: {"x": 70, "y": 10}})
    built = build({"op": "SET_HEADLINE", "value": "Pain frais"}, config=cfg)
    assert not built.fixable_errors and not built.rejected
    out = apply_stored_operations(cfg, built.operations, built.photos).model_dump(mode="json")
    assert out["hero"]["headline"] == "Pain frais"
    assert out["focalPoints"] == {HERO: {"x": 30, "y": 20}, G0: {"x": 70, "y": 10}}


def test_copywriter_regeneration_keeps_points_for_surviving_urls_only() -> None:
    previous = cfg_with({HERO: {"x": 30, "y": 20}, G0: {"x": 70, "y": 10}})
    new = make_config()
    new["gallery"] = []
    new_cfg = SiteConfig.model_validate(new)
    kept = keep_existing_layout(new_cfg, previous)
    assert kept.model_dump(mode="json")["focalPoints"] == {HERO: {"x": 30, "y": 20}}  # la photo G0 n'existe plus : point retiré
    v1 = keep_existing_layout(new_cfg, {**make_config(), "focalPoints": {HERO: {"x": 1, "y": 2}}})
    assert v1.model_dump(mode="json")["focalPoints"] == {HERO: {"x": 1, "y": 2}}
