"""Étape 78 : export .zip « Zéro Otage ». Aucun réseau, aucune base."""

from __future__ import annotations

import io
import json
import zipfile
from datetime import UTC, datetime
from typing import Any

import pytest

import core.site_export as se
from core.config import get_settings
from core.media_guard import site_media_prefix
from core.site_export import SiteExportError, build_site_zip, export_filename
from tests.test_api import AUTH_HEADERS
from tests.test_merchant_links import (  # noqa: F401 - fixture autouse _env réutilisée
    BID, MERCHANT_HEADERS, SLUG, Harness, _env, call,
)

NOW = datetime(2026, 12, 8, 10, 30, tzinfo=UTC)
BUSINESS = {"id": BID, "name": "Boulangerie Test", "slug": SLUG, "custom_domain": None}


def cfg(*images: str) -> dict[str, Any]:
    return {
        "hero": {"headline": "Pain frais", "subheadline": "Tous les jours", "heroImage": images[0] if images else ""},
        "socialProof": {"rating": 4.8, "reviewCount": 3, "featuredReviews": [{"author": "Léa", "text": "Excellent pain"}]},
        "servicesOrMenu": [{"name": "Baguette", "price": "1,10 €", "description": "Tradition",
                            "image": images[1] if len(images) > 1 else None}],
        "gallery": [{"url": u, "alt": "x"} for u in images[2:]],
        "practicalInfo": {"hours": ["Lun-Ven 7h-19h"], "address": "1 rue du Four"},
        "legal": {"companyName": "SARL Test", "siret": "12345678901234", "address": "1 rue", "contact": {"phone": "0102030405"}},
        "faq": [{"question": "Livrez-vous ?", "answer": "Non."}],
    }


def url(name: str) -> str:
    return site_media_prefix() + name


async def photo_ok(path: str) -> bytes:
    return b"IMG:" + path.encode()


def names(blob: bytes) -> list[str]:
    return zipfile.ZipFile(io.BytesIO(blob)).namelist()


async def build(config: dict[str, Any] | None, quotes: list[dict[str, Any]] | None = None, fetch: Any = photo_ok) -> bytes:
    return await build_site_zip(business=BUSINESS, site_config=config, fetch_photo=fetch, quotes=quotes, now=NOW)


@pytest.mark.asyncio
async def test_zip_content() -> None:
    config = cfg(url("a/hero.webp"), url("a/card.webp"))
    blob = await build(config)
    root = f"{SLUG}-site/"
    assert set(names(blob)) == {root + "LISEZMOI.txt", root + "contenu.txt", root + "donnees-du-site.json",
                                root + "photos/01-card.webp", root + "photos/02-hero.webp"}
    zf = zipfile.ZipFile(io.BytesIO(blob))
    data = json.loads(zf.read(root + "donnees-du-site.json"))
    assert data["siteConfig"] == config and data["business"]["slug"] == SLUG
    text = zf.read(root + "contenu.txt").decode()
    assert "1,10 €" in text and "Lun-Ven 7h-19h" in text and "Excellent pain" in text and "Livrez-vous ?" in text
    readme = zf.read(root + "LISEZMOI.txt").decode()
    assert "08/12/2026 11:30" in readme and "vous appartiennent" in readme and get_settings().brand_name in readme
    assert "demandes-de-devis.csv" not in "".join(names(blob))


@pytest.mark.asyncio
async def test_photos_dedup_and_traps_ignored() -> None:
    good = url("a/hero.webp")
    config = cfg(good, good, "https://example.com/x.webp", url("../secret.webp"), url("a/b c.webp"),
                 "https://images.unsplash.com/photo-1")
    fetched: list[str] = []

    async def fetch(path: str) -> bytes:
        fetched.append(path)
        return b"x"

    blob = await build(config, fetch=fetch)
    assert fetched == ["a/hero.webp"]
    assert [n for n in names(blob) if "/photos/" in n] == [f"{SLUG}-site/photos/01-hero.webp"]
    assert "4 image(s)" in zipfile.ZipFile(io.BytesIO(blob)).read(f"{SLUG}-site/LISEZMOI.txt").decode()


@pytest.mark.asyncio
async def test_caps(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(se, "MAX_EXPORT_PHOTOS", 2)
    with pytest.raises(SiteExportError, match="volumineux"):
        await build(cfg(url("1.webp"), url("2.webp"), url("3.webp")))
    monkeypatch.setattr(se, "MAX_EXPORT_PHOTOS", 60)
    monkeypatch.setattr(se, "MAX_EXPORT_BYTES", 10)

    async def big(path: str) -> bytes:
        return b"x" * 8

    with pytest.raises(SiteExportError, match="volumineux"):
        await build(cfg(url("1.webp"), url("2.webp")), fetch=big)


@pytest.mark.asyncio
async def test_fetch_failure_and_purged_site() -> None:
    async def boom(path: str) -> bytes:
        raise RuntimeError("secret/chemin")

    with pytest.raises(SiteExportError, match="Photos illisibles") as err:
        await build(cfg(url("1.webp")), fetch=boom)
    assert "secret" not in str(err.value)
    for empty in (None, {}):
        with pytest.raises(SiteExportError) as purged:
            await build(empty)
        assert purged.value.status_code == 409


@pytest.mark.asyncio
async def test_quotes_csv() -> None:
    quotes = [{"id": "1", "created_at": "2026-01-01", "name": "=cmd|' /C calc'!A0", "phone": "+33", "email": "a@b.fr",
               "service": "x", "message": "a;b", "status": "NEW", "handled_at": None}]
    blob = await build(cfg(url("1.webp")), quotes=quotes)
    raw = zipfile.ZipFile(io.BytesIO(blob)).read(f"{SLUG}-site/demandes-de-devis.csv")
    assert raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    assert text.splitlines()[0] == "id;created_at;name;phone;email;service;message;status;handled_at"
    assert "'=cmd" in text and ";=cmd" not in text and '"a;b"' in text and ";+33;" in text


def test_export_filename_paris() -> None:
    assert export_filename("abc", datetime(2026, 12, 8, 23, 30, tzinfo=UTC)) == "abc-site-2026-12-09.zip"


class FakeSource:
    def __init__(self) -> None:
        self.config = cfg(url("a/hero.webp"))
        self.quote_calls = 0
        self.fail_quotes = False

    async def get_business(self, slug: str) -> dict[str, Any] | None:
        return {**BUSINESS, "site_config": self.config} if slug == SLUG else None

    async def list_quotes(self, business_id: str) -> list[dict[str, Any]]:
        self.quote_calls += 1
        if self.fail_quotes:
            raise RuntimeError("db")
        return [{"id": "1", "name": "Marc", "created_at": "2026-01-01"}]

    async def fetch_photo(self, path: str) -> bytes:
        return b"img"


def harness(src: FakeSource) -> Harness:
    h = Harness()
    h.app = __import__("main").create_app(store=h.jobs, chat=object(), concierge=h.svc,  # type: ignore[arg-type]
                                          merchant_store=h.links, push_store=None, export_source=src)
    return h


@pytest.mark.asyncio
async def test_qg_route() -> None:
    src = FakeSource()
    h = harness(src)
    r = await call(h, "GET", f"/businesses/{SLUG}/export.zip", token=None, headers={})
    assert r.status_code == 401
    r = await call(h, "GET", f"/businesses/{SLUG}/export.zip", token=None, headers=AUTH_HEADERS)
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    assert r.headers["cache-control"] == "no-store" and "attachment" in r.headers["content-disposition"]
    assert f"{SLUG}-site/demandes-de-devis.csv" in names(r.content)
    r = await call(h, "GET", "/businesses/inconnu/export.zip", token=None, headers=AUTH_HEADERS)
    assert r.status_code == 404
    src.fail_quotes = True
    r = await call(h, "GET", f"/businesses/{SLUG}/export.zip", token=None, headers=AUTH_HEADERS)
    assert r.status_code == 503 and "db" not in r.text
    src.fail_quotes, src.config = False, {}
    r = await call(h, "GET", f"/businesses/{SLUG}/export.zip", token=None, headers=AUTH_HEADERS)
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_merchant_route() -> None:
    src = FakeSource()
    h = harness(src)
    token = await h.token()
    r = await call(h, "POST", f"/merchant/{SLUG}/export", token=token, headers=AUTH_HEADERS)
    assert r.status_code == 401  # secret du QG refusé
    r = await call(h, "POST", f"/merchant/{SLUG}/export", token="z" * 43)
    assert r.status_code == 401 and src.quote_calls == 0
    r = await call(h, "POST", f"/merchant/{SLUG}/export", token=token)
    assert r.status_code == 200 and src.quote_calls == 0
    assert not any(n.endswith(".csv") for n in names(r.content))
    r = await call(h, "POST", f"/merchant/{SLUG}/export", token=token)
    assert r.status_code == 429 and "une minute" in r.text


# ---------------------------------------------------------------- relecture : téléphones dans le CSV


def test_csv_phone_kept_but_formula_neutralised() -> None:
    from core.site_export import _csv_cell

    assert _csv_cell("+33 6 12 34 56 78") == "+33 6 12 34 56 78"
    assert _csv_cell("+1-555-0100") == "+1-555-0100"
    assert _csv_cell("+SUM(A1)") == "'+SUM(A1)"
    assert _csv_cell("-2+3") == "'-2+3"


class FailingPhotos(FakeSource):
    def __init__(self) -> None:
        super().__init__()
        self.fail = True

    async def fetch_photo(self, path: str) -> bytes:
        if self.fail:
            raise RuntimeError("stockage")
        return b"img"


@pytest.mark.asyncio
async def test_merchant_failed_export_does_not_consume_the_minute() -> None:
    src = FailingPhotos()
    h = harness(src)
    token = await h.token()
    r = await call(h, "POST", f"/merchant/{SLUG}/export", token=token)
    assert r.status_code == 422 and "illisibles" in r.text
    src.fail = False
    assert (await call(h, "POST", f"/merchant/{SLUG}/export", token=token)).status_code == 200


@pytest.mark.asyncio
async def test_photos_downloaded_in_parallel_and_in_order() -> None:
    import asyncio as aio

    from core.site_export import build_site_zip

    running, peak = 0, 0

    async def fetch(path: str) -> bytes:
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await aio.sleep(0.01)
        running -= 1
        return path.encode()

    config = cfg(*(url(f"a/p{i:02d}.webp") for i in range(20)))
    content = await build_site_zip(business=BUSINESS, site_config=config, fetch_photo=fetch, quotes=None,
                                   now=datetime.now(UTC))
    photos = sorted(n for n in names(content) if "/photos/" in n)
    assert len(photos) == 20 and 1 < peak <= 8
