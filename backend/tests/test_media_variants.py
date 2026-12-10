"""Variantes 800/400 : fabrication, chemins, envoi ordonné, script de rattrapage (sans réseau)."""

from __future__ import annotations

import asyncio
import io
from typing import Any

import httpx
from PIL import Image

from agents import site_media as sm
from scripts import media_variants as mv

PREFIX = "https://x.supabase.co/storage/v1/object/public/site-media/"


def _jpeg(width: int, height: int) -> bytes:
    img = Image.effect_noise((width, height), 60).convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=Image.Exif().tobytes())
    return buf.getvalue()


def test_variant_sizes_format_and_no_exif() -> None:
    processed = sm.process_image(_jpeg(2000, 1000))
    assert set(processed.variants) == {800, 400}
    for width, data in processed.variants.items():
        img = Image.open(io.BytesIO(data))
        assert img.format == "WEBP"
        assert img.width <= width
        assert abs(img.width / img.height - 2.0) < 0.02
        assert not img.getexif()
        assert "exif" not in img.info
    assert Image.open(io.BytesIO(processed.webp)).width == 1600


def test_narrow_image_not_upscaled() -> None:
    processed = sm.process_image(_jpeg(500, 700))
    assert set(processed.variants) == {800, 400}
    assert Image.open(io.BytesIO(processed.variants[800])).size == (500, 700)
    assert Image.open(io.BytesIO(processed.variants[400])).width == 400


def test_variant_path() -> None:
    assert sm.variant_path("biz/abc.webp", 800) == "biz/abc-800.webp"
    assert sm.variant_path("biz/abc.webp", 400) == "biz/abc-400.webp"


class FakeStore:
    def __init__(self, fail_on: str | None = None) -> None:
        self.calls: list[str] = []
        self.fail_on = fail_on

    async def put(self, path: str, data: bytes, content_type: str) -> str:
        if self.fail_on and self.fail_on in path:
            raise RuntimeError("boom")
        self.calls.append(path)
        return f"https://cdn/{path}"


def test_put_with_variants_order_and_url() -> None:
    processed = sm.process_image(_jpeg(1200, 900))
    store = FakeStore()
    url = asyncio.run(sm.put_with_variants(store, "b/h.webp", processed))
    assert store.calls == ["b/h-800.webp", "b/h-400.webp", "b/h.webp"]
    assert url == "https://cdn/b/h.webp"


def test_put_with_variants_failure_skips_main() -> None:
    processed = sm.process_image(_jpeg(1200, 900))
    store = FakeStore(fail_on="-400")
    try:
        asyncio.run(sm.put_with_variants(store, "b/h.webp", processed))
        raise AssertionError("aurait dû lever")
    except RuntimeError:
        pass
    assert "b/h.webp" not in store.calls


def test_extract_and_classify() -> None:
    config = {
        "hero": {"image": {"url": PREFIX + "b1/a.webp"}},
        "gallery": [{"url": PREFIX + "b1/a-800.webp"}, {"url": "https://lh3.googleusercontent.com/p/x.jpg"}],
        "legal": {"note": "voir https://exemple.fr/page"},
        "n": 3,
    }
    originals, variants, external = mv.classify(mv.extract_image_urls(config), PREFIX)
    assert originals == [PREFIX + "b1/a.webp"]
    assert variants == [PREFIX + "b1/a-800.webp"]
    assert external == ["https://lh3.googleusercontent.com/p/x.jpg"]


def test_dry_run_never_writes() -> None:
    rows: list[dict[str, Any]] = [
        {"slug": "boulange", "site_config": {"hero": {"url": PREFIX + "b1/a.webp"},
                                              "gallery": [{"url": "https://img.autre.com/z.png"}]}},
    ]
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, str(request.url)))
        return httpx.Response(404)

    async def go() -> mv.Report:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            return await mv.run(rows, http, FakeStore(), PREFIX, apply=False)

    report = asyncio.run(go())
    assert report.missing == [PREFIX + "b1/a.webp"]
    assert report.generated == 0
    assert report.external == {"boulange": {"img.autre.com"}}
    assert all(method == "HEAD" for method, _ in seen)


def test_apply_writes_missing_variants() -> None:
    original = Image.open(io.BytesIO(sm.process_image(_jpeg(1600, 1000)).webp))
    buf = io.BytesIO()
    original.save(buf, format="WEBP")
    payload = buf.getvalue()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "HEAD":
            return httpx.Response(404)
        return httpx.Response(200, content=payload)

    store = FakeStore()
    rows: list[dict[str, Any]] = [{"slug": "s", "site_config": {"hero": {"heroImage": PREFIX + "b1/a.webp"}}}]

    async def go() -> mv.Report:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            return await mv.run(rows, http, store, PREFIX, apply=True)

    report = asyncio.run(go())
    assert report.generated == 1 and not report.failed
    assert sorted(store.calls) == ["b1/a-400.webp", "b1/a-800.webp"]


def test_extract_external_without_extension_and_ignores_maps() -> None:
    config = {
        "hero": {"heroImage": "https://images.unsplash.com/photo-123?w=1600"},
        "practicalInfo": {"googleMapsEmbedUrl": "https://www.google.com/maps/embed?pb=x"},
    }
    _, _, external = mv.classify(mv.extract_image_urls(config), PREFIX)
    assert external == ["https://images.unsplash.com/photo-123?w=1600"]
