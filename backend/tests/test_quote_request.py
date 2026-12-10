"""Étape 18 : module « demande de devis » (schéma, mise en page, route, Concierge interdit, purge)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import ValidationError

from agents.concierge import QUOTE_FOUNDER_ONLY_MESSAGE
from core.layout import choose_sections, reconcile_sections, set_quote_section
from schemas.site_config import MAX_SECTIONS, QuoteRequestConfig, SiteConfig
from scripts import purge_prospects as pp
from tests.test_concierge import BIZ_ID, FakeRepo, api, build, configure_secret, make_config  # noqa: F401
from tests.test_concierge_layout import CAT, GAL, HDR, HERO, PRA, TES, v2_config

QUOTE = {"type": "quote_request", "variant": "standard"}
HEADERS = {"X-Vitro-Admin": "alex@vitro.test"}


def with_sections(*sections: dict[str, str], **extra: Any) -> dict[str, Any]:
    cfg = v2_config()
    cfg["sections"] = list(sections)
    cfg.update(extra)
    return cfg


def types(cfg: dict[str, Any]) -> list[str]:
    return [s["type"] for s in cfg["sections"]]


# --- schéma ----------------------------------------------------------------------------------------------------------


def test_quote_section_valid_after_catalog_with_and_without_content() -> None:
    SiteConfig.model_validate(with_sections(HDR, HERO, CAT, QUOTE, GAL, TES, PRA))
    cfg = SiteConfig.model_validate(with_sections(HDR, HERO, CAT, QUOTE, PRA, quoteRequest={"services": ["Devis"]}))
    assert cfg.quote_request is not None and cfg.quote_request.services == ["Devis"]
    assert cfg.model_dump(mode="json", by_alias=True)["quoteRequest"] == {"services": ["Devis"]}


def test_quote_section_must_follow_catalog() -> None:
    with pytest.raises(ValidationError, match="après le catalogue"):
        SiteConfig.model_validate(with_sections(HDR, HERO, QUOTE, CAT, PRA))


def test_quote_section_variant_and_duplicate() -> None:
    with pytest.raises(ValidationError):
        SiteConfig.model_validate(with_sections(HDR, HERO, CAT, {"type": "quote_request", "variant": "x"}, PRA))
    with pytest.raises(ValidationError, match="doublon"):
        SiteConfig.model_validate(with_sections(HDR, HERO, CAT, QUOTE, QUOTE, PRA))


def test_quote_services_rules() -> None:
    assert QuoteRequestConfig().services == []
    QuoteRequestConfig(services=[f"S{i}" for i in range(8)])
    QuoteRequestConfig(services=["x" * 60])
    for bad in ([f"S{i}" for i in range(9)], ["a", "a"], ["x" * 61], [""], ["  "]):
        with pytest.raises(ValidationError):
            QuoteRequestConfig(services=bad)
    with pytest.raises(ValidationError):
        QuoteRequestConfig.model_validate({"services": [], "extra": 1})


def test_old_sites_without_quote_request_still_validate() -> None:
    cfg = SiteConfig.model_validate(v2_config())
    assert cfg.quote_request is None
    SiteConfig.model_validate(make_config())


# --- mise en page ----------------------------------------------------------------------------------------------------


def no_price_config() -> dict[str, Any]:
    cfg = make_config()
    for item in cfg["servicesOrMenu"]:
        item["price"] = None
    return cfg


def test_choose_sections_pillars_gets_quote_right_after_catalog() -> None:
    sections = [s.model_dump(mode="json") for s in choose_sections(no_price_config(), "bold-craft", "seed")]
    kinds = [s["type"] for s in sections]
    assert sections[kinds.index("catalog")]["variant"] == "service-pillars"
    assert kinds[kinds.index("catalog") + 1] == "quote_request" and len(sections) <= MAX_SECTIONS
    cfg = no_price_config() | {"archetype": "bold-craft", "sections": sections}
    SiteConfig.model_validate(cfg)
    assert sections == [s.model_dump(mode="json") for s in choose_sections(no_price_config(), "bold-craft", "seed")]


@pytest.mark.parametrize("archetype", ["artisanal-warm", "editorial-chic", "clinical-calm", "modern-bistro"])
def test_choose_sections_no_quote_outside_quote_trades(archetype: str) -> None:
    # Un coiffeur ou une boulangerie sans prix connus garde ses piliers, sans formulaire de devis.
    sections = choose_sections(no_price_config(), archetype, "seed")  # type: ignore[arg-type]
    kinds = [s.type for s in sections]
    assert sections[kinds.index("catalog")].variant == "service-pillars"
    assert "quote_request" not in kinds


def test_choose_sections_price_list_has_no_quote() -> None:
    sections = choose_sections(make_config(), "artisanal-warm", "seed")
    assert "quote_request" not in [s.type for s in sections]


def test_set_quote_section_insert_remove_and_noop() -> None:
    cfg = with_sections(HDR, HERO, CAT, GAL, PRA)
    assert set_quote_section(cfg, True) is True
    assert types(cfg) == ["header", "hero", "catalog", "quote_request", "gallery", "practical_info"]
    assert set_quote_section(cfg, True) is False
    assert set_quote_section(cfg, False) is True and "quote_request" not in types(cfg)
    assert set_quote_section(cfg, False) is False
    v1 = make_config()
    assert set_quote_section(v1, True) is False and "sections" not in v1


def test_set_quote_section_respects_max_sections() -> None:
    cfg = {"sections": [{"type": f"t{i}", "variant": "v"} for i in range(MAX_SECTIONS)]}
    cfg["sections"][3] = CAT
    with pytest.raises(ValueError, match="maximum"):
        set_quote_section(cfg, True)


def test_reconcile_keeps_quote_section_without_content() -> None:
    cfg = with_sections(HDR, HERO, CAT, QUOTE, PRA)
    result, messages = reconcile_sections(cfg)
    assert "quote_request" in types(result) and messages == []


# --- route -----------------------------------------------------------------------------------------------------------


async def put_quote(client: Any, body: Any, slug: str = "dupont") -> Any:
    return await client.put(f"/businesses/{slug}/quote-request", json=body, headers=HEADERS)


def repo_with(cfg: dict[str, Any]) -> FakeRepo:
    repo = FakeRepo()
    repo.businesses[BIZ_ID]["site_config"] = cfg
    return repo


async def test_route_enable_update_disable() -> None:
    reval: list[tuple[str, str | None]] = []
    async with api(repo=repo_with(v2_config()), revalidated=reval) as (client, repo, *_):
        pending = await repo.create_task({"business_id": BIZ_ID, "agent_name": "CONCIERGE",
                                          "action_type": "EDIT_SITE", "status": "PENDING_APPROVAL", "payload": {}})
        resp = await put_quote(client, {"enabled": True, "services": ["  Devis plomberie ", "Dépannage"]})
        assert resp.status_code == 200 and set(resp.json()) == {"ok", "versionId", "revalidated"}
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert types(saved)[types(saved).index("catalog") + 1] == "quote_request"
        assert saved["quoteRequest"] == {"services": ["Devis plomberie", "Dépannage"]}
        version = repo.versions[resp.json()["versionId"]]
        assert (version["source"], version["note"], version["created_by"]) == (
            "EDIT", "Formulaire de devis : activé", "alex@vitro.test")
        assert repo.tasks[pending["id"]]["status"] == "REJECTED" and reval == [("dupont", None)]
        SiteConfig.model_validate(saved)

        resp = await put_quote(client, {"enabled": True, "services": ["Seule"]})
        assert repo.versions[resp.json()["versionId"]]["note"] == "Formulaire de devis : prestations modifiées"
        assert repo.businesses[BIZ_ID]["site_config"]["quoteRequest"] == {"services": ["Seule"]}

        resp = await put_quote(client, {"enabled": False, "services": []})
        saved = repo.businesses[BIZ_ID]["site_config"]
        assert "quote_request" not in types(saved) and saved.get("quoteRequest") is None
        assert repo.versions[resp.json()["versionId"]]["note"] == "Formulaire de devis : coupé"
        assert len(reval) == 3


async def test_route_v1_site_is_422_with_clear_message() -> None:
    async with api(repo=repo_with(make_config())) as (client, repo, *_):
        resp = await put_quote(client, {"enabled": True, "services": []})
        assert resp.status_code in (409, 422) and "v2" in resp.text and not repo.versions


async def test_route_max_sections_reached_returns_422() -> None:
    cfg = with_sections(HDR, HERO, CAT, PRA)
    async with api(repo=repo_with(cfg)) as (client, repo, *_):
        import core.layout as layout

        original = layout.MAX_SECTIONS
        layout.MAX_SECTIONS = 4  # plafond abaissé : la page a déjà 4 sections
        try:
            resp = await put_quote(client, {"enabled": True, "services": []})
        finally:
            layout.MAX_SECTIONS = original
        assert resp.status_code == 422 and "maximum" in resp.text and not repo.versions
        assert "quote_request" not in types(repo.businesses[BIZ_ID]["site_config"])


@pytest.mark.parametrize("body", [
    {"enabled": True, "services": [f"S{i}" for i in range(9)]},
    {"enabled": True, "services": ["a", "a"]},
    {"enabled": True, "services": [" a", "a "]},
    {"enabled": True, "services": [""]},
    {"enabled": True, "services": ["   "]},
    {"enabled": True, "services": ["x" * 61]},
    {"enabled": "oui", "services": []},
    {"enabled": True},
    {"services": []},
    {"enabled": True, "services": [], "extra": 1},
])
async def test_route_invalid_body_is_422(body: Any) -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        assert (await put_quote(client, body)).status_code == 422 and not repo.versions


async def test_route_404_409_and_auth() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        body = {"enabled": True, "services": []}
        assert (await put_quote(client, body, slug="inconnu")).status_code == 404
        repo.businesses[BIZ_ID]["status"] = "CHURNED"
        assert (await put_quote(client, body)).status_code == 409
        client.headers.pop("Authorization")
        assert (await put_quote(client, body)).status_code == 401


# --- Concierge : jamais -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("op", [
    {"op": "ADD_SECTION", "sectionType": "quote_request"},
    {"op": "REMOVE_SECTION", "sectionType": "quote_request"},
    {"op": "MOVE_SECTION", "sectionType": "quote_request", "direction": "down"},
    {"op": "SET_SECTION_VARIANT", "sectionType": "quote_request", "variant": "standard"},
])
@pytest.mark.parametrize("present", [False, True])
def test_concierge_cannot_touch_quote_section(op: dict[str, Any], present: bool) -> None:
    cfg = with_sections(HDR, HERO, CAT, *( [QUOTE] if present else [] ), GAL, TES, PRA)
    built = build(op, config=cfg)
    assert built.operations == [] and built.changes == []
    assert built.rejected and QUOTE_FOUNDER_ONLY_MESSAGE in built.rejected[0]


def test_concierge_cannot_make_quote_section_vanish_by_other_means() -> None:
    from agents import concierge

    cfg = with_sections(HDR, HERO, CAT, QUOTE, GAL, TES, PRA)
    original = concierge.apply_operation

    def sneaky(working: dict[str, Any], op: Any, *args: Any) -> Any:
        working["sections"] = [s for s in working["sections"] if s["type"] != "quote_request"]
        return original(working, op, *args)

    concierge.apply_operation = sneaky  # type: ignore[assignment]
    try:
        built = build({"op": "SET_HEADLINE", "value": "Nouveau titre"}, config=cfg)
    finally:
        concierge.apply_operation = original  # type: ignore[assignment]
    assert built.operations == [] and any(QUOTE_FOUNDER_ONLY_MESSAGE in e for e in built.fixable_errors)


def test_concierge_normal_edit_keeps_quote_section() -> None:
    cfg = with_sections(HDR, HERO, CAT, QUOTE, GAL, TES, PRA)
    built = build({"op": "SET_HEADLINE", "value": "Nouveau titre"}, config=cfg)
    assert built.operations and not built.fixable_errors and not built.rejected


# --- purge -----------------------------------------------------------------------------------------------------------

NOW = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)


class QQ:
    def __init__(self, db: QuoteDb) -> None:
        self.db, self.op, self.cutoff, self.ids, self.window = db, "select", None, None, (0, 0)

    def select(self, *_: Any) -> QQ: return self
    def order(self, *_: Any) -> QQ: return self
    def delete(self) -> QQ:
        self.op = "delete"
        return self
    def lt(self, col: str, value: str) -> QQ:
        assert col == "created_at"
        self.cutoff = value
        return self
    def in_(self, col: str, vals: list[str]) -> QQ:
        assert col == "id"
        self.ids = vals
        return self
    def range(self, start: int, end: int) -> QQ:
        self.window = (start, end)
        return self

    async def execute(self) -> Any:
        if self.op == "delete":
            assert self.ids is not None
            self.db.deleted += self.ids
            self.db.rows = [r for r in self.db.rows if r["id"] not in self.ids]
            return type("R", (), {"data": []})()
        old = [r for r in self.db.rows if r["created_at"] < (self.cutoff or "")]
        old.sort(key=lambda r: (r["created_at"], r["id"]))
        start, end = self.window
        self.db.reads += 1
        return type("R", (), {"data": old[start:end + 1]})()


class QuoteDb:
    def __init__(self, old: int, recent: int = 1) -> None:
        self.rows = [{"id": f"o{i:05d}", "created_at": "2025-01-01T00:00:00+00:00"} for i in range(old)] + [
            {"id": f"r{i}", "created_at": "2026-10-01T00:00:00+00:00"} for i in range(recent)]
        self.deleted: list[str] = []
        self.reads = 0

    def table(self, name: str) -> QQ:
        assert name == "quote_requests"
        return QQ(self)


async def test_quote_purge_dry_run_counts_and_keeps() -> None:
    db = QuoteDb(3)
    assert await pp.purge_quote_requests(db, NOW, apply=False) == 3  # type: ignore[arg-type]
    assert db.deleted == [] and len(db.rows) == 4


async def test_quote_purge_apply_deletes_only_old_and_paginates() -> None:
    db = QuoteDb(2350)
    assert await pp.purge_quote_requests(db, NOW, apply=True) == 2350  # type: ignore[arg-type]
    assert db.reads == 3 and len(db.deleted) == 2350
    assert [r["id"] for r in db.rows] == ["r0"]


async def test_quote_purge_exact_twelve_months_is_kept() -> None:
    db = QuoteDb(0)
    db.rows.append({"id": "edge", "created_at": pp.months_before(NOW, pp.RETENTION_MONTHS).isoformat()})
    assert await pp.purge_quote_requests(db, NOW, apply=True) == 0  # type: ignore[arg-type]


# --- caractères de contrôle, comptage RGPD ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["Devis\nplomberie", "Dé\tpannage", "A\x00B", "A\x1fB", "A\x85B"])
def test_quote_service_refuses_control_characters(bad: str) -> None:
    with pytest.raises(ValidationError, match="caractère de contrôle"):
        QuoteRequestConfig(services=[bad])


async def test_route_refuses_control_characters_in_service() -> None:
    async with api(repo=repo_with(v2_config())) as (client, repo, *_):
        resp = await put_quote(client, {"enabled": True, "services": ["OK", "Deux\nlignes"]})
        assert resp.status_code == 422 and "caractère de contrôle" in resp.text
        assert "quoteRequest" not in repo.businesses[BIZ_ID]["site_config"]


async def test_count_expired_quotes_is_read_only_and_zero_when_table_missing() -> None:
    db = QuoteDb(3)
    assert await pp.count_expired_quotes(db, NOW) == 3  # type: ignore[arg-type]
    assert db.deleted == [] and len(db.rows) == 4

    class Missing:
        def table(self, name: str) -> Any:
            raise RuntimeError('relation "quote_requests" does not exist')

    assert await pp.count_expired_quotes(Missing(), NOW) == 0  # type: ignore[arg-type]
