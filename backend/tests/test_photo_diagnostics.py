"""Étape 50 : photos jamais écartées en silence, matériel vide retenté, clichés interdits."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

import agents.copywriter as copywriter
from agents.copywriter import SYSTEM_BASE, find_cliches, material_needs_rebuild, run_copywriter
from agents.site_media import Candidate, _rate_and_store, build_material, process_image
from core.llm import LlmResult, LlmUsage
from schemas.raw_business import SiteMaterial
from tests.test_copywriter import FakeDb, _material, _MemStore, _Router, make_raw
from tests.test_site_media import FakeStore, noise

BIZ = "11111111-1111-1111-1111-111111111111"


class _RatingLlm:
    def __init__(self, ratings: list[dict[str, Any]]) -> None:
        self.ratings = ratings

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        return LlmResult(json.dumps({"photos": self.ratings}), LlmUsage("fake", 10, 10, 0))


def _cands(n: int, source: str = "GOOGLE") -> list[Candidate]:
    return [Candidate(source, f"https://lh3.test/{i}.jpg?token=secret", None, process_image(noise(seed=i)), i)  # type: ignore[arg-type]
            for i in range(n)]


def _rating(i: int, quality: int = 5, kind: str = "vitrine") -> dict[str, Any]:
    return {"id": i, "quality": quality, "kind": kind, "alt": "Devanture", "watermark": False}


async def test_google_download_failure_is_counted_without_url() -> None:
    async def resolver(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    raw = make_raw(photos=["https://lh3.test/a.jpg?token=secret", "https://lh3.test/b.jpg"])
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(404))) as http:
        material, _ = await build_material(raw, None, BIZ, llm=_RatingLlm([]), store=FakeStore(), http=http,  # type: ignore[arg-type]
                                           resolver=resolver)
    assert material.photos == []
    assert material.errors == ["2 photo(s) Google non téléchargée(s) ou refusée(s) (taille, format)"]
    assert "secret" not in " ".join(material.errors) and "http" not in " ".join(material.errors)


async def test_missing_rating_low_quality_and_excluded_kind_are_aggregated() -> None:
    cands = _cands(5)
    ratings = [_rating(0), _rating(1, quality=2), _rating(2, quality=1), _rating(3, kind="logo")]  # 4 : sans note
    errors: list[str] = []
    photos, _ = await _rate_and_store(cands, BIZ, _RatingLlm(ratings), FakeStore(), None, errors)  # type: ignore[arg-type]
    assert len(photos) == 1
    assert "1 photo(s) Google sans note de la vision (écartée(s))" in errors
    assert "2 photo(s) Google écartée(s) : qualité insuffisante (< 3)" in errors
    assert "1 photo(s) Google écartée(s) : type logo" in errors
    assert len(errors) == 3 and "secret" not in " ".join(errors)


async def test_excluded_kinds_are_listed_per_type_and_source() -> None:
    cands = _cands(3, "SITE")
    ratings = [_rating(0, kind="texte"), _rating(1, kind="equipe"), _rating(2, kind="texte")]
    errors: list[str] = []
    await _rate_and_store(cands, BIZ, _RatingLlm(ratings), FakeStore(), None, errors)  # type: ignore[arg-type]
    assert sorted(errors) == ["1 photo(s) de l'ancien site écartée(s) : type equipe",
                              "2 photo(s) de l'ancien site écartée(s) : type texte"]


# --- Matériel vide retenté ---------------------------------------------------------------------


def test_material_needs_rebuild_rules() -> None:
    empty = SiteMaterial(extracted_at="2026-11-25T10:00:00Z")
    assert material_needs_rebuild(make_raw(material=None))
    assert material_needs_rebuild(make_raw(material=empty))  # photos Google disponibles
    assert not material_needs_rebuild(make_raw(material=empty, photos=[]))  # rien à retenter : pas de boucle
    assert not material_needs_rebuild(make_raw(material=_material()))


def _patch_build(monkeypatch: pytest.MonkeyPatch, material: SiteMaterial) -> list[int]:
    calls: list[int] = []

    async def fake_build(*args: Any, **kwargs: Any) -> tuple[SiteMaterial, None]:
        calls.append(1)
        return material, None

    monkeypatch.setattr(copywriter, "build_material", fake_build)
    return calls


def _saved_material(db: FakeDb) -> bool:
    return any(t == "businesses" and isinstance(v, dict) and "raw_data" in v for t, _, v in db.writes)


async def test_zero_photo_material_with_google_photos_is_not_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _patch_build(monkeypatch, SiteMaterial(extracted_at="2026-11-30T10:00:00Z"))  # 0 photo, 0 erreur
    db = FakeDb(make_raw(material=None))
    await run_copywriter("dupont", db=db, llm=_Router(), store=_MemStore())  # type: ignore[arg-type]
    assert calls == [1] and not _saved_material(db)


async def test_zero_photo_material_without_google_photos_is_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_build(monkeypatch, SiteMaterial(extracted_at="2026-11-30T10:00:00Z"))
    db = FakeDb(make_raw(material=None, photos=[]))
    await run_copywriter("dupont", db=db, llm=_Router(), store=_MemStore())  # type: ignore[arg-type]
    assert _saved_material(db)


async def test_existing_empty_material_is_rebuilt_once_when_google_photos_exist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _patch_build(monkeypatch, _material())
    empty = SiteMaterial(extracted_at="2026-11-25T10:00:00Z")
    db = FakeDb(make_raw(material=empty))
    await run_copywriter("dupont", db=db, llm=_Router(), store=_MemStore())  # type: ignore[arg-type]
    assert calls == [1] and _saved_material(db)


async def test_existing_empty_material_without_google_photos_is_not_rebuilt(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _patch_build(monkeypatch, _material())
    db = FakeDb(make_raw(material=SiteMaterial(extracted_at="2026-11-25T10:00:00Z"), photos=[]))
    await run_copywriter("dupont", db=db, llm=_Router(), store=_MemStore())  # type: ignore[arg-type]
    assert calls == []


# --- Clichés -----------------------------------------------------------------------------------


def test_system_prompt_bans_cliches() -> None:
    flat = " ".join(SYSTEM_BASE.split())
    assert "8. Évite ces tournures toutes faites" in flat and "régaler vos pauses gourmandes" in flat
    assert "préfère un fait concret tiré des données" in flat


def test_find_cliches_ignores_case_and_accents() -> None:
    assert "regaler vos pauses gourmandes" in find_cliches("RÉGALER VOS PAUSES GOURMANDES, chaque matin.")
    assert "au coeur de" in find_cliches("Au cœur de Lyon")
    assert "n'hesitez pas a" in find_cliches("N’hésitez pas à passer")
    assert find_cliches("Pains au levain, ouvert du mardi au samedi dès 7 h.") == []
    assert find_cliches("Un passage rapide") == []  # « passage » n'est pas « passion »


# --- Repli du hero : jamais une photo Google refusée par la vision ------------------------------


async def test_rejected_google_photos_are_counted() -> None:
    cands = _cands(3)
    ratings = [_rating(0, quality=2), _rating(1, kind="logo"), {**_rating(2), "watermark": True}]
    errors: list[str] = []
    rejected: dict[str, int] = {}
    photos, _ = await _rate_and_store(cands, BIZ, _RatingLlm(ratings), FakeStore(), None, errors, rejected)  # type: ignore[arg-type]
    assert photos == [] and rejected == {"GOOGLE": 3}


def test_fallback_hero_never_reuses_a_rejected_google_photo() -> None:
    photos = ["https://lh3.test/a.jpg"]
    rejected = make_raw(photos=photos).model_copy(update={"material": SiteMaterial(
        extracted_at="2026-11-30T00:00:00Z", errors=["1 photo(s) Google écartée(s) : type logo"], google_rejected=1)})
    assert copywriter._fallback_hero(rejected) != photos[0]
    failed = make_raw(photos=photos).model_copy(update={"material": SiteMaterial(
        extracted_at="2026-11-30T00:00:00Z", errors=["1 photo(s) Google non téléchargée(s) ou refusée(s) (taille, format)"])})
    assert copywriter._fallback_hero(failed) == photos[0]
