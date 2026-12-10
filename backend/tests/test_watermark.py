"""Étape 41 : jamais de photo avec filigrane ou signature (vision, filtre d'adresse, Concierge, script de scan)."""

from __future__ import annotations

import io
import json
import random
from typing import Any

import httpx
import pytest
from PIL import Image

import agents.site_media as site_media
from agents.concierge import WATERMARK_WARNING, process_upload, propose_edit
from agents.site_media import (
    VISION_JSON_SCHEMA,
    VISION_SYSTEM,
    Candidate,
    _rate_and_store,
    copy_unrated_photo,
    is_stock_image_url,
    parse_ratings,
    process_image,
)
from core.llm import LlmResult, LlmUsage
from schemas.raw_business import RawBusiness
from scripts.scan_watermarks import batches, media_urls_in_config, rate_urls, replace_flagged
from tests.test_concierge import PROFILE, FakeLlm, MemStore, make_config, make_raw_data, ops_reply
from tests.test_site_media import FakeStore, noise

BIZ = "11111111-1111-1111-1111-111111111111"


# --- Filtre d'adresse -------------------------------------------------------------------


@pytest.mark.parametrize("url", [
    "https://image.shutterstock.com/z/a.jpg", "https://shutterstock.com/a.jpg", "https://media.gettyimages.com/a.jpg",
    "https://www.gettyimages.fr/x", "https://stock.adobe.com/x", "https://t4.ftcdn.net/jpg/1.jpg",
    "https://cdn.istockphoto.com/a", "https://www.alamy.com/a", "https://IMAGE.DREAMSTIME.COM./a",
    "https://static.canstockphoto.fr/a", "https://cdn.pond5.com/a", "https://www.123rf.com/a",
    "https://static3.depositphotos.com/a", "https://www.bigstockphoto.com/a",
])
def test_stock_hosts_detected(url: str) -> None:
    assert is_stock_image_url(url)


@pytest.mark.parametrize("url", [
    "https://notshutterstock.com/a.jpg", "https://shutterstock.com.evil.fr/a", "https://boulangerie.fr/shutterstock.jpg",
    "https://lh3.googleusercontent.com/a", "https://adobe.com/x", "https://example.com/?u=stock.adobe.com",
    "https://gettyimages.evil.com/a",
])
def test_regular_hosts_not_stock(url: str) -> None:
    assert not is_stock_image_url(url)


@pytest.mark.parametrize("url", ["", "not a url", "http://[::1", "https://", "//", "https://exa mple.com:99999999/a"])
def test_malformed_url_never_raises(url: str) -> None:
    assert is_stock_image_url(url) is False


async def test_copy_unrated_photo_refuses_stock_without_network() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("aucun téléchargement attendu")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        store = FakeStore()
        assert await copy_unrated_photo("https://image.shutterstock.com/a.jpg", BIZ, store=store, http=http) is None
        assert store.items == {}


# --- Vision -----------------------------------------------------------------------------


def test_schema_requires_watermark_and_prompt_mentions_it() -> None:
    item = VISION_JSON_SCHEMA["properties"]["photos"]["items"]
    assert "watermark" in item["required"] and item["properties"]["watermark"] == {"type": "boolean"}
    assert "watermark" in VISION_SYSTEM and "Getty" in VISION_SYSTEM and "n'est PAS" in VISION_SYSTEM


def test_rating_watermark_defaults_to_false() -> None:
    text = json.dumps({"photos": [{"id": 0, "quality": 4, "kind": "produit", "alt": "Pain"},
                                  {"id": 1, "quality": 4, "kind": "produit", "alt": "Pain", "watermark": True}]})
    ratings = parse_ratings(text, 2)
    assert ratings[0].watermark is False and ratings[1].watermark is True


class WatermarkLlm:
    def __init__(self, flags: list[bool]) -> None:
        self.flags = flags

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        photos = [{"id": i, "quality": 5, "kind": "produit", "alt": f"Photo {i}", "watermark": f}
                  for i, f in enumerate(self.flags)]
        return LlmResult(json.dumps({"photos": photos}), LlmUsage("fake", 10, 10, 0))


async def test_rate_and_store_drops_watermarked_photo_without_upload() -> None:
    cands = [Candidate("SITE", f"https://old-site.fr/{i}.jpg?token=secret", None, process_image(noise(seed=i)), i)
             for i in range(2)]
    store, errors = FakeStore(), []
    photos, _ = await _rate_and_store(cands, BIZ, WatermarkLlm([True, False]), store, None, errors)  # type: ignore[arg-type]
    assert len(photos) == 1 and photos[0].source_url.startswith("https://old-site.fr/1.jpg")
    assert len([k for k in store.items if not k.endswith(("-800.webp", "-400.webp"))]) == 1
    assert len(errors) == 1 and "filigrane" in errors[0] and "secret" not in errors[0] and "old-site.fr" in errors[0]


async def test_build_material_skips_stock_google_photos(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(404)

    raw = RawBusiness.model_validate({**make_raw_data(), "photos": ["https://image.shutterstock.com/a.jpg"]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        material, _ = await site_media.build_material(
            raw, None, BIZ, llm=WatermarkLlm([]), store=FakeStore(), http=http  # type: ignore[arg-type]
        )
    assert seen == [] and material.photos == []
    assert any("banque d'images" in e for e in material.errors)


# --- Concierge --------------------------------------------------------------------------


def jpeg() -> bytes:
    out = io.BytesIO()
    Image.frombytes("RGB", (800, 600), random.Random(5).randbytes(800 * 600 * 3)).save(out, format="JPEG")
    return out.getvalue()


@pytest.mark.parametrize("flag", [True, False])
async def test_process_upload_flags_watermark(flag: bool) -> None:
    reply = json.dumps({"photos": [{"id": 0, "quality": 4, "kind": "produit", "alt": "Pain", "watermark": flag}]})
    photo, _ = await process_upload(jpeg(), "a.jpg", BIZ, FakeLlm(reply), MemStore(), "m")  # type: ignore[arg-type]
    assert photo.watermark_suspect is flag


async def test_process_upload_without_rating_keeps_current_behaviour() -> None:
    from core.llm import LlmError

    photo, _ = await process_upload(jpeg(), "a.jpg", BIZ, FakeLlm(LlmError("down")), MemStore(), "m")  # type: ignore[arg-type]
    assert photo.watermark_suspect is False and photo.alt == "Photo ajoutée par le commerce"


@pytest.mark.parametrize("suspect", [True, False])
async def test_proposal_using_suspect_upload_warns_founder(suspect: bool) -> None:
    data = make_raw_data()
    data["uploads"][0]["watermark_suspect"] = suspect
    raw = RawBusiness.model_validate(data)
    llm = FakeLlm(ops_reply({"op": "SET_HERO_PHOTO", "photoId": 3}, summary="Nouvelle photo."))
    proposal = await propose_edit(make_config(), raw, "Mets ma photo", llm, PROFILE)  # type: ignore[arg-type]
    assert proposal.operations
    assert (WATERMARK_WARNING in proposal.summary) is suspect
    assert "filigrane ou signature possible" in WATERMARK_WARNING


# --- Script de scan ---------------------------------------------------------------------

P = "https://test.supabase.co/storage/v1/object/public/site-media/"


def scan_config(hero: str, gallery: list[str], service_image: str | None = None) -> dict[str, Any]:
    cfg = make_config()
    cfg["hero"]["heroImage"] = hero
    cfg["gallery"] = [{"url": u, "alt": "x"} for u in gallery]
    cfg["servicesOrMenu"][0]["image"] = service_image
    return cfg


def test_media_urls_in_config_ignores_external_and_dedupes() -> None:
    cfg = scan_config(P + "a.webp", [P + "a.webp", P + "b.webp", "https://x.fr/c.jpg"], P + "d.webp")
    assert media_urls_in_config(cfg, P) == [P + "a.webp", P + "d.webp", P + "b.webp"]


def test_replace_hero_uses_other_safe_photo() -> None:
    cfg = scan_config(P + "bad.webp", [P + "ok1.webp", P + "ok2.webp", P + "ok3.webp"])
    new, notes = replace_flagged(cfg, {P + "bad.webp"}, P)
    assert new["hero"]["heroImage"] == P + "ok1.webp" and cfg["hero"]["heroImage"] == P + "bad.webp"
    assert notes


def test_replace_hero_falls_back_when_no_safe_photo() -> None:
    from agents.copywriter import FALLBACK_HERO_IMAGES

    cfg = scan_config(P + "bad.webp", [])
    new, _ = replace_flagged(cfg, {P + "bad.webp"}, P, "boulangerie")
    assert new["hero"]["heroImage"] == FALLBACK_HERO_IMAGES["boulangerie"]
    other, _ = replace_flagged(cfg, {P + "bad.webp"}, P, "inconnu")
    assert other["hero"]["heroImage"].startswith("https://images.unsplash.com/")


def test_replace_gallery_removes_flagged_and_card_uses_other_or_none() -> None:
    cfg = scan_config(P + "h.webp", [P + "bad.webp", P + "g2.webp", P + "g3.webp", P + "g4.webp"], P + "bad.webp")
    new, _ = replace_flagged(cfg, {P + "bad.webp"}, P)
    assert [g["url"] for g in new["gallery"]] == [P + "g2.webp", P + "g3.webp", P + "g4.webp"]
    assert new["servicesOrMenu"][0]["image"] == P + "g2.webp"
    only, _ = replace_flagged(scan_config(P + "bad.webp", [], P + "bad.webp"), {P + "bad.webp"}, P)
    assert only["servicesOrMenu"][0]["image"] is None


def test_replace_flagged_noop_and_valid_config() -> None:
    from schemas.site_config import SiteConfig

    cfg = scan_config(P + "bad.webp", [P + "a.webp", P + "b.webp", P + "c.webp"])
    same, notes = replace_flagged(cfg, set(), P)
    assert same == cfg and notes == []
    new, _ = replace_flagged(cfg, {P + "bad.webp", P + "a.webp"}, P)
    SiteConfig.model_validate(new)


def test_batches_split_by_16() -> None:
    assert [len(b) for b in batches([str(i) for i in range(35)])] == [16, 16, 3]


async def test_rate_urls_flags_and_counts_unreadable() -> None:
    good = io.BytesIO()
    Image.new("RGB", (900, 700), (10, 120, 200)).save(good, format="WEBP")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("missing.webp") or request.url.path.endswith("-800.webp"):
            return httpx.Response(404)
        return httpx.Response(200, content=good.getvalue())

    urls = [P + "a.webp", P + "missing.webp", P + "c.webp"]
    llm = WatermarkLlm([False, True])  # 2 images lisibles : la 2e (c.webp) est signalée
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        out = await rate_urls(llm, http, urls)  # type: ignore[arg-type]
    assert out.flagged == {P + "c.webp"} and out.unreadable == 1 and out.unrated == 0
    assert out.evaluated == {P + "a.webp", P + "c.webp"}


async def test_rate_urls_counts_unrated_when_index_missing() -> None:
    good = io.BytesIO()
    Image.new("RGB", (900, 700), (10, 120, 200)).save(good, format="WEBP")

    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=good.getvalue()))) as http:
        out = await rate_urls(WatermarkLlm([False]), http, [P + "a.webp", P + "b.webp"])  # type: ignore[arg-type]
    assert out.unrated == 1 and out.evaluated == {P + "a.webp"}


def test_replace_resets_hero_alt_and_limits_replacement_to_evaluated() -> None:
    cfg = scan_config(P + "bad.webp", [P + "unseen.webp", P + "seen.webp"])
    cfg["hero"]["heroImageAlt"] = "Devanture"
    new, _ = replace_flagged(cfg, {P + "bad.webp"}, P, evaluated={P + "seen.webp"})
    assert new["hero"]["heroImage"] == P + "seen.webp" and new["hero"]["heroImageAlt"] is None


def test_mark_suspect_marks_material_and_uploads_and_stays_valid() -> None:
    from scripts.scan_watermarks import mark_suspect

    data = make_raw_data()
    url = data["uploads"][0]["url"]
    marked, count = mark_suspect(data, {url, data["material"]["photos"][0]["url"]})
    assert count == 2 and RawBusiness.model_validate(marked).uploads[0].watermark_suspect
    assert data["uploads"][0].get("watermark_suspect") is None


# --- Écriture sous verrou ---------------------------------------------------------------


def _repo_with_flagged() -> tuple[Any, str, str]:
    from tests.test_concierge import BIZ_ID, G1, FakeRepo

    repo = FakeRepo()
    repo.businesses[BIZ_ID]["raw_data"]["material"]["photos"][1]["url"] = G1
    return repo, BIZ_ID, G1


async def test_fix_business_rereads_fresh_config_and_marks_raw_data(monkeypatch: pytest.MonkeyPatch) -> None:
    from agents.concierge import config_hash
    from scripts import scan_watermarks as sw
    from tests.test_concierge import G1, HERO

    revalidated: list[str] = []

    async def fake_reval(slug: str, domain: str | None) -> bool:
        revalidated.append(slug)
        return True

    monkeypatch.setattr(sw, "revalidate_site", fake_reval)
    repo, biz_id, _ = _repo_with_flagged()
    business = await repo.get_business_by_id(biz_id)
    seen = config_hash(business["site_config"])
    # modification concurrente compatible : le fondateur change le titre pendant le scan
    repo.businesses[biz_id]["site_config"]["hero"]["headline"] = "Titre changé"
    ok = await sw.fix_business(repo, business, {G1}, {HERO, G1}, "https://test.supabase.co/storage/v1/object/public/site-media/", seen)
    assert ok and revalidated == ["dupont"]
    stored = repo.businesses[biz_id]
    assert stored["site_config"]["hero"]["headline"] == "Titre changé"  # ne repart pas du config évalué
    assert all(g["url"] != G1 for g in stored["site_config"]["gallery"]) and len(repo.versions) == 1
    flagged = [p for p in stored["raw_data"]["material"]["photos"] if p.get("watermark_suspect")]
    assert [p["url"] for p in flagged] == [G1]


async def test_fix_business_skips_when_flagged_photo_disappeared(monkeypatch: pytest.MonkeyPatch) -> None:
    from agents.concierge import config_hash
    from scripts import scan_watermarks as sw
    from tests.test_concierge import G1

    async def fake_reval(slug: str, domain: str | None) -> bool:
        raise AssertionError("pas de revalidation")

    monkeypatch.setattr(sw, "revalidate_site", fake_reval)
    repo, biz_id, _ = _repo_with_flagged()
    business = await repo.get_business_by_id(biz_id)
    seen = config_hash(business["site_config"])
    repo.businesses[biz_id]["site_config"]["gallery"] = []  # la photo signalée n'y est plus
    ok = await sw.fix_business(repo, business, {G1}, {G1}, "https://test.supabase.co/storage/v1/object/public/site-media/", seen)
    assert ok is False and repo.versions == {}


# --- Matériel stocké, Concierge ---------------------------------------------------------


def test_select_photos_ignores_suspect_material() -> None:
    from schemas.raw_business import SiteMaterial

    data = make_raw_data()["material"]
    data["photos"][1]["watermark_suspect"] = True
    selection = site_media.select_photos(SiteMaterial.model_validate(data))
    urls = [selection.hero.url if selection.hero else None, *[p.url for p in selection.gallery]]
    assert data["photos"][1]["url"] not in urls


def test_catalog_drops_suspect_material_but_keeps_suspect_uploads() -> None:
    from agents.concierge import build_catalog
    from tests.test_concierge import G2, UP

    data = make_raw_data()
    data["material"]["photos"][2]["watermark_suspect"] = True  # G2, non affichée
    data["uploads"][0]["watermark_suspect"] = True
    urls = [c.url for c in build_catalog(make_config(), RawBusiness.model_validate(data))]
    assert G2 not in urls and UP in urls


async def test_task_payload_carries_watermark_warning() -> None:
    from agents.concierge import ConciergeService
    from tests.test_concierge import FakeRepo

    repo = FakeRepo()
    repo.businesses["11111111-1111-1111-1111-111111111111"]["raw_data"]["uploads"][0]["watermark_suspect"] = True
    llm = FakeLlm(ops_reply({"op": "SET_HERO_PHOTO", "photoId": 3}, summary="Nouvelle photo."))
    service = ConciergeService(repo, llm, MemStore())  # type: ignore[arg-type]
    prepared = await service.prepare("dupont")
    outcome = await service.propose(prepared, "Mets ma photo", None)
    assert outcome.task is not None and outcome.task["payload"]["watermark_warning"] is True
    assert WATERMARK_WARNING in outcome.task["payload"]["summary"]


# --- Adresse : IDNA et URL sans schéma --------------------------------------------------


@pytest.mark.parametrize("url", ["shutterstock.com/photo/1.jpg", "image.shutterstock.com/a", "//stock.adobe.com/x"])
def test_schemeless_stock_urls_detected(url: str) -> None:
    assert is_stock_image_url(url)


@pytest.mark.parametrize("url", ["boulangerie.fr/shutterstock.com", "exämple.fr/a", "xn--exmple-cua.fr/a", "\u00e9.fr"])
def test_schemeless_and_idna_non_stock(url: str) -> None:
    assert is_stock_image_url(url) is False
