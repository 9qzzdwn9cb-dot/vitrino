"""Matériel de l'ancien site : filtrage d'images, notation, vérification des produits, sélection."""

from __future__ import annotations

import io
import json
import random
from typing import Any

import httpx
from PIL import Image
import pytest

import agents.site_media as site_media
from agents.site_media import (
    ImageRejected,
    attach_product_images,
    build_material,
    parse_ratings,
    process_image,
    select_photos,
    verify_services,
)
from core.llm import LlmError, LlmResult, LlmUsage
from schemas.raw_business import MediaPhoto, RawBusiness, RawService, SiteMaterial
from tests.test_copywriter import make_raw

BIZ = "11111111-1111-1111-1111-111111111111"


async def resolver(host: str, port: int) -> list[str]:
    return ["93.184.216.34"]


def noise(size: tuple[int, int] = (800, 600), seed: int = 0, fmt: str = "JPEG", mode: str = "RGB") -> bytes:
    rng = random.Random(seed)
    img = Image.frombytes("RGB", size, rng.randbytes(size[0] * size[1] * 3))
    out = io.BytesIO()
    img.convert(mode).save(out, format=fmt)
    return out.getvalue()


def png_transparent(size: tuple[int, int] = (800, 600)) -> bytes:
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    for x in range(100, 200):
        for y in range(100, 200):
            img.putpixel((x, y), (255, 0, 0, 255))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def flat(size: tuple[int, int] = (800, 600)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, (120, 130, 140)).save(out, format="JPEG")
    return out.getvalue()


class FakeStore:
    def __init__(self, fail: bool = False) -> None:
        self.items: dict[str, bytes] = {}
        self.fail = fail

    async def put(self, path: str, data: bytes, content_type: str) -> str:
        if self.fail:
            raise RuntimeError("storage down")
        assert content_type == "image/webp"
        self.items[path] = data
        return f"https://test.supabase.co/storage/v1/object/public/site-media/{path}"


class VisionLlm:
    """Note toutes les images à 4 (kind selon `kinds`) et renvoie `services` pour l'extraction."""

    def __init__(self, kinds: list[str] | None = None, services: list[dict[str, Any]] | None = None,
                 fail_vision: bool = False, fail_text: bool = False) -> None:
        self.kinds = kinds
        self.services = services or []
        self.fail_vision = fail_vision
        self.fail_text = fail_text
        self.calls: list[dict[str, Any]] = []

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        self.calls.append(kwargs)
        usage = LlmUsage("fake", 1000, 100, 0)
        images = kwargs.get("images", ())
        if images:
            if self.fail_vision:
                raise LlmError("quota")
            kinds = self.kinds or ["produit"] * len(images)
            photos = [{"id": i, "quality": 4, "kind": kinds[i % len(kinds)], "alt": f"Photo {i}"}
                      for i in range(len(images))]
            return LlmResult(json.dumps({"photos": photos}), usage)
        if self.fail_text:
            raise LlmError("quota")
        return LlmResult(json.dumps({"services": self.services}), usage)


def site_transport(images: dict[str, bytes], html: str, extra: dict[str, str] | None = None) -> httpx.MockTransport:
    pages = {"/": html, **(extra or {})}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/robots.txt":
            return httpx.Response(404)
        if path in pages:
            return httpx.Response(200, text=pages[path], headers={"content-type": "text/html"})
        if request.headers["host"] == "lh3.googleusercontent.com" or path in images:
            key = path if path in images else "/" + path.rsplit("/", 1)[-1]
            if key in images:
                return httpx.Response(200, content=images[key], headers={"content-type": "image/jpeg"})
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def client(transport: httpx.MockTransport) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=transport, follow_redirects=False)


# --- Traitement d'image ----------------------------------------------------------------


def test_process_image_normalizes_to_webp_without_metadata() -> None:
    out = process_image(noise((2400, 1600)))
    img = Image.open(io.BytesIO(out.webp))
    assert img.format == "WEBP" and max(img.size) == 1600
    assert not img.getexif()
    assert (out.width, out.height) == img.size


@pytest.mark.parametrize(
    "data,reason",
    [
        (noise((300, 300)), "petite"),
        (noise((500, 450)), "petite"),  # max < 600
        (noise((2000, 500)), "rapport"),
        (flat(), "uniforme"),
        (png_transparent(), "transparente"),
        (b"pas une image", "illisible"),
    ],
)
def test_process_image_rejections(data: bytes, reason: str) -> None:
    with pytest.raises(ImageRejected, match=reason):
        process_image(data)


def test_process_image_rejects_gif() -> None:
    out = io.BytesIO()
    Image.frombytes("RGB", (800, 600), random.Random(1).randbytes(800 * 600 * 3)).save(
        out, format="GIF")
    with pytest.raises(ImageRejected, match="format non supporté"):
        process_image(out.getvalue())


# --- build_material ----------------------------------------------------------------------

HOME = """<html><body><img src="/a.jpg" alt="Croissant pur beurre"><img src="/b.jpg"><img src="/dup.jpg">
<img src="/small.jpg"><img src="/flat.jpg"><img src="/logo.png"><img src="/t.png">
<p>{text}</p></body></html>"""
TEXT = ("Croissant pur beurre 1,20 € feuilleté. Baguette tradition 1,10 €. " + "Boulangerie artisanale. " * 15)


def images_fixture() -> dict[str, bytes]:
    a = noise(seed=1)
    return {"/a.jpg": a, "/b.jpg": noise((600, 800), seed=2), "/dup.jpg": a, "/small.jpg": noise((200, 200), seed=3),
            "/flat.jpg": flat(), "/t.png": png_transparent(), "/g1.jpg": noise(seed=9), "/g2.jpg": noise(seed=10)}


async def test_build_material_full_pipeline() -> None:
    raw = make_raw(photos=["https://lh3.googleusercontent.com/g1.jpg", "https://lh3.googleusercontent.com/g2.jpg"])
    llm = VisionLlm(services=[
        {"name": "Croissant pur beurre", "price": "1,20 €", "description": None},
        {"name": "Baguette tradition", "price": "9,99 €", "description": "Inventée"},
        {"name": "Tarte aux fraises", "price": "3 €", "description": None},
    ])
    store = FakeStore()
    transport = site_transport(images_fixture(), HOME.format(text=TEXT))
    material, usage = await build_material(raw, "http://exemple.fr/", BIZ, llm=llm, store=store,
                                           http=client(transport), resolver=resolver)

    # a.jpg et dup.jpg identiques -> 1 seule ; petite, unie, logo, transparente écartées ; + 2 Google
    sources = [(p.source, p.source_url.rsplit("/", 1)[-1]) for p in material.photos]
    assert sorted(sources) == sorted([("SITE", "a.jpg"), ("SITE", "b.jpg"), ("GOOGLE", "g1.jpg"),
                                      ("GOOGLE", "g2.jpg")])
    assert len([k for k in store.items if not k.endswith(('-800.webp', '-400.webp'))]) == 4  # photos retenues (+ 2 variantes chacune)
    assert all(p.url.endswith(".webp") and f"/{BIZ}/" in p.url for p in material.photos)
    assert next(p for p in material.photos if p.source_url.endswith("a.jpg")).html_alt == "Croissant pur beurre"

    # Vérification par le code : prix inventé / description inventée / produit absent
    by_name = {s.name: s for s in material.services}
    assert set(by_name) == {"Croissant pur beurre", "Baguette tradition"}
    assert by_name["Croissant pur beurre"].price == "1,20 €"
    assert by_name["Baguette tradition"].price is None and by_name["Baguette tradition"].description is None
    assert by_name["Croissant pur beurre"].image == next(
        p.url for p in material.photos if p.source_url.endswith("a.jpg"))
    assert by_name["Baguette tradition"].image is None

    assert len(llm.calls) == 2 and len(llm.calls[0]["images"]) == 4  # a, b, g1, g2
    assert usage is not None and usage.input_tokens == 2000
    assert material.pages_read == 1 and material.errors == []


async def test_vision_sends_at_most_16_images_google_capped_at_4() -> None:
    page = "".join(f'<img src="/s{i}.jpg">' for i in range(25))
    images = {f"/s{i}.jpg": noise((640, 640), seed=100 + i) for i in range(25)}
    images.update({f"/g{i}.jpg": noise(seed=200 + i) for i in range(6)})
    raw = make_raw(photos=[f"https://lh3.googleusercontent.com/g{i}.jpg" for i in range(6)])
    llm = VisionLlm()
    await build_material(raw, "https://exemple.fr/", BIZ, llm=llm, store=FakeStore(),
                         http=client(site_transport(images, f"<html>{page}</html>")), resolver=resolver)
    assert len(llm.calls[0]["images"]) == 16


async def test_unreachable_site_still_uses_google_photos() -> None:
    raw = make_raw(photos=["https://lh3.googleusercontent.com/g1.jpg"])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.headers["host"] == "lh3.googleusercontent.com":
            return httpx.Response(200, content=noise(seed=5), headers={"content-type": "image/jpeg"})
        raise httpx.ConnectError("down")

    llm = VisionLlm()
    material, _ = await build_material(raw, "https://mort.fr/", BIZ, llm=llm, store=FakeStore(),
                                       http=client(httpx.MockTransport(handler)), resolver=resolver)
    assert [p.source for p in material.photos] == ["GOOGLE"]
    assert material.errors and material.pages_read == 0
    assert len(llm.calls) == 1  # pas de texte => pas d'extraction de produits


async def test_old_website_falls_back_to_raw_website_and_private_url_is_noted() -> None:
    raw = make_raw(photos=[], website="https://exemple.fr/")
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["host"])
        return httpx.Response(404)

    material, _ = await build_material(raw, None, BIZ, llm=VisionLlm(), store=FakeStore(),
                                       http=client(httpx.MockTransport(handler)), resolver=resolver)
    assert material.source_url == "https://exemple.fr/" and "exemple.fr" in seen

    seen.clear()
    material, _ = await build_material(raw, "http://127.0.0.1/", BIZ, llm=VisionLlm(), store=FakeStore(),
                                       http=client(httpx.MockTransport(handler)), resolver=resolver)
    assert seen == [] and material.errors


async def test_llm_and_storage_failures_never_raise() -> None:
    raw = make_raw(photos=["https://lh3.googleusercontent.com/g1.jpg"])
    transport = site_transport(images_fixture(), HOME.format(text=TEXT))
    material, usage = await build_material(
        raw, "https://exemple.fr/", BIZ, llm=VisionLlm(fail_vision=True, fail_text=True), store=FakeStore(),
        http=client(transport), resolver=resolver)
    assert material.photos == [] and material.services == [] and usage is None
    assert len(material.errors) == 2

    material, _ = await build_material(raw, "https://exemple.fr/", BIZ, llm=VisionLlm(), store=FakeStore(fail=True),
                                       http=client(transport), resolver=resolver)
    assert material.photos == [] and any("Téléversement" in e for e in material.errors)


async def test_discarded_and_unrated_photos_are_not_uploaded() -> None:
    raw = make_raw(photos=[])
    transport = site_transport(images_fixture(), '<html><img src="/a.jpg"><img src="/b.jpg"></html>')
    llm = VisionLlm(kinds=["logo", "produit"])
    store = FakeStore()
    material, _ = await build_material(raw, "https://exemple.fr/", BIZ, llm=llm, store=store,
                                       http=client(transport), resolver=resolver)
    assert len(material.photos) == 1 and len([k for k in store.items if not k.endswith(('-800.webp', '-400.webp'))]) == 1


def test_parse_ratings_ignores_unknown_and_invalid_ids() -> None:
    text = json.dumps({"photos": [
        {"id": 0, "quality": 5, "kind": "plat", "alt": "Un plat"},
        {"id": 7, "quality": 5, "kind": "plat", "alt": "inconnue"},
        {"id": 1, "quality": 9, "kind": "plat", "alt": "note invalide"},
        {"id": 0, "quality": 1, "kind": "autre", "alt": "doublon"},
    ]})
    assert list(parse_ratings(text, 2)) == [0]
    assert parse_ratings("pas du json", 2) == {}


# --- Vérification des produits --------------------------------------------------------

SOURCE = "Nos tarifs : Baguette tradition 1,30 € — Éclair au chocolat 2.50 €. Pain d’épeautre : au levain naturel."


def test_verify_services_keeps_only_what_is_in_the_text() -> None:
    items = [
        {"name": "baguette TRADITION", "price": "1.30 €", "description": None},  # casse + virgule/point
        {"name": "Éclair au chocolat", "price": "2,50 €", "description": None},
        {"name": "Pain d'épeautre", "price": "4 €", "description": "au levain naturel"},  # apostrophe, prix inventé
        {"name": "Tarte", "price": "3 €", "description": None},  # nom absent
        {"name": "Baguette tradition", "price": None, "description": None},  # doublon
    ]
    result = verify_services(items, SOURCE)
    assert [(s.name, s.price, s.description) for s in result] == [
        ("baguette TRADITION", "1.30 €", None),
        ("Éclair au chocolat", "2,50 €", None),
        ("Pain d'épeautre", None, "au levain naturel"),
    ]


def test_verify_services_invented_description_dropped() -> None:
    result = verify_services([{"name": "Éclair au chocolat", "price": None, "description": "Fait avec amour"}], SOURCE)
    assert result[0].description is None


# --- select_photos (pure) ---------------------------------------------------------------


def photo(i: int, source: str = "SITE", quality: int = 4, kind: str = "produit", w: int = 800, h: int = 600,
          **kw: Any) -> MediaPhoto:
    return MediaPhoto.model_validate({
        "url": f"https://s.test/{source.lower()}{i}.webp", "source": source, "source_url": f"https://o.test/{i}.jpg",
        "width": w, "height": h, "quality": quality, "kind": kind, "alt": f"Photo {i}", **kw})


def material(photos: list[MediaPhoto], services: list[RawService] | None = None) -> SiteMaterial:
    return SiteMaterial(extracted_at="2026-11-21T10:00:00Z", pages_read=1, photos=photos, services=services or [])


def _chosen_urls(sel: Any) -> list[str]:
    return ([sel.hero.url] if sel.hero else []) + [g.url for g in sel.gallery]


def test_select_site_first_then_owner_photos_no_client_photo_when_enough() -> None:
    # Choix A (09/12/2026) : ancien site (8 au plus), puis photos du propriétaire de la fiche, 10 au total ;
    # photos de clients seulement s'il en manque.
    photos = ([photo(i) for i in range(10)] + [photo(i, "GOOGLE", by_owner=True) for i in range(10, 14)]
              + [photo(i, "GOOGLE") for i in range(14, 18)])
    urls = _chosen_urls(select_photos(material(photos)))
    assert sum("/site" in u for u in urls) == 8 and sum("/google1" in u for u in urls) == 2
    assert not any(u.endswith(("google14.webp", "google15.webp", "google16.webp", "google17.webp")) for u in urls)
    assert len(set(urls)) == 10


def test_select_owner_photos_fill_gallery_without_site() -> None:
    sel = select_photos(material([photo(i, "GOOGLE", by_owner=True) for i in range(12)]))
    assert sel.hero is not None and len(sel.gallery) == 9  # 10 choisies, 1 en hero


def test_select_client_photos_at_most_two_and_only_when_missing() -> None:
    sel = select_photos(material([photo(i, "GOOGLE") for i in range(9)]))
    assert len(_chosen_urls(sel)) == 2  # aucune photo du propriétaire : 2 photos de clients au plus
    mixed = [photo(0, "GOOGLE", by_owner=True), photo(1, "GOOGLE", by_owner=True)] + [
        photo(i, "GOOGLE") for i in range(2, 6)]
    assert len(_chosen_urls(select_photos(material(mixed)))) == 4  # 2 du propriétaire + 2 de clients
    owners = [photo(i, "GOOGLE", by_owner=True) for i in range(4)] + [photo(9, "GOOGLE")]
    assert not any(u.endswith("google9.webp") for u in _chosen_urls(select_photos(material(owners))))


def test_select_filters_quality_and_kinds() -> None:
    photos = [photo(0, quality=2), photo(1, kind="logo"), photo(2, kind="texte"), photo(3, kind="autre"),
              photo(4, "GOOGLE")]
    sel = select_photos(material(photos))
    assert sel.hero is not None and sel.hero.url.endswith("google4.webp") and sel.gallery == []
    assert select_photos(material([photo(0, quality=1)])).hero is None


def test_select_orders_by_quality_stably_and_picks_landscape_hero() -> None:
    photos = [photo(0, quality=3, w=600, h=800), photo(1, quality=5, w=600, h=800), photo(2, quality=5),
              photo(3, quality=4, kind="ambiance")]
    sel = select_photos(material(photos))
    assert sel.hero is not None and sel.hero.url.endswith("site2.webp")  # première paysage de bon type
    assert [g.url[-10:] for g in sel.gallery] == ["site1.webp", "site3.webp", "site0.webp"]


def test_select_hero_falls_back_to_first_chosen_when_no_landscape() -> None:
    sel = select_photos(material([photo(0, w=600, h=800, quality=5), photo(1, w=600, h=800)]))
    assert sel.hero is not None and sel.hero.url.endswith("site0.webp")


def test_select_gallery_excludes_product_images_and_hero() -> None:
    photos = [photo(0), photo(1), photo(2)]
    services = [RawService(name="Croissant", image=photos[1].url)]
    sel = select_photos(material(photos, services))
    assert sel.product_images == {"Croissant": photos[1].url}
    assert [g.url for g in sel.gallery] == [photos[2].url] and sel.hero == photos[0]


def test_select_empty() -> None:
    sel = select_photos(material([]))
    assert sel.hero is None and sel.gallery == [] and sel.product_images == {}


def test_raw_business_roundtrip_with_material() -> None:
    raw = make_raw(material=material([photo(0)]).model_dump())
    assert RawBusiness.model_validate(raw.model_dump(mode="json")).material is not None


def test_select_photos_prefers_wide_hero_over_square() -> None:
    square = photo(1, "SITE", quality=5, kind="produit", w=800, h=800)
    wide = photo(2, "GOOGLE", quality=4, kind="vitrine", w=1600, h=678)
    selection = select_photos(material([square, wide]))
    assert selection.hero is not None and selection.hero.url == wide.url
    assert [p.url for p in selection.gallery] == [square.url]


# --- Vérification stricte des produits (mots entiers, prix proche du nom) ---------------------


def test_price_must_follow_the_product_name_closely() -> None:
    text = "12 rue des Lilas Paris. Baguette 1,10 € Croissant 1,30 € merci"
    items = [
        {"name": "Croissant", "price": "12 €", "description": None},  # le 12 est l'adresse
        {"name": "Baguette", "price": "1,30 €", "description": None},  # prix d'un autre produit
    ]
    assert [(s.name, s.price) for s in verify_services(items, text)] == [("Croissant", None), ("Baguette", None)]
    ok = verify_services([{"name": "Croissant", "price": "1,30 €", "description": None},
                          {"name": "Baguette", "price": "1.10 EUR", "description": None}], text)
    assert [(s.name, s.price) for s in ok] == [("Croissant", "1,30 €"), ("Baguette", "1.10 EUR")]


def test_price_needs_a_currency_and_a_short_distance() -> None:
    far = "Croissant " + "délicieux " * 12 + "1,30 €"
    assert verify_services([{"name": "Croissant", "price": "1,30 €", "description": None}], far)[0].price is None
    no_currency = "Croissant 130 grammes"
    assert verify_services([{"name": "Croissant", "price": "130", "description": None}], no_currency)[0].price is None


def test_product_name_must_match_whole_words_and_have_three_letters() -> None:
    text = "Nous aimons le painting et le pain-au-chocolat. Un OK."
    items = [{"name": "pain", "price": None, "description": None}, {"name": "paint", "price": None,
             "description": None}, {"name": "ok", "price": None, "description": None}]
    assert [s.name for s in verify_services(items, text)] == ["pain"]  # « pain » dans « pain-au-chocolat »
    assert verify_services([{"name": "pain", "price": None, "description": None}], "Un painting superbe") == []


def _site_photo(i: int, url: str, alt: str | None) -> MediaPhoto:
    return MediaPhoto.model_validate({
        "url": f"https://s.test/{i}.webp", "source": "SITE", "source_url": url, "width": 800, "height": 600,
        "quality": 4, "kind": "produit", "alt": "Photo", "html_alt": alt})


def test_product_images_longest_name_wins_and_one_photo_per_product() -> None:
    services = [RawService(name="Pain"), RawService(name="Pain au chocolat"), RawService(name="Croissant")]
    photos = [_site_photo(0, "https://o.test/pain-au-chocolat.jpg", None),
              _site_photo(1, "https://o.test/img1.jpg", "Un croissant doré"),
              _site_photo(2, "https://o.test/img2.jpg", "Un croissant aussi"),
              _site_photo(3, "https://o.test/painting.jpg", None)]
    result = {s.name: s.image for s in attach_product_images(services, photos)}
    assert result == {"Pain": None, "Pain au chocolat": "https://s.test/0.webp", "Croissant": "https://s.test/1.webp"}


# --- Bombes d'images ----------------------------------------------------------------------


def _solid_png(size: tuple[int, int]) -> bytes:
    out = io.BytesIO()
    Image.new("L", size, 128).save(out, format="PNG", compress_level=9)
    return out.getvalue()


@pytest.mark.parametrize("size", [(6000, 5000), (9000, 5000), (20000, 20000)])  # 30 M, 45 M (avertissement), 400 M
def test_huge_images_are_rejected_before_decoding(size: tuple[int, int]) -> None:
    with pytest.raises(ImageRejected):
        process_image(_solid_png(size))


# --- Délais et pannes de la phase d'exploration ----------------------------------------------


async def test_crawl_crash_keeps_google_photos(monkeypatch: pytest.MonkeyPatch) -> None:
    async def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("bug inattendu")

    monkeypatch.setattr(site_media, "crawl_site", boom)
    raw = make_raw(photos=["https://lh3.googleusercontent.com/g1.jpg"])
    material, _ = await build_material(raw, "https://exemple.fr/", BIZ, llm=VisionLlm(), store=FakeStore(),
                                       http=client(site_transport(images_fixture(), "<html></html>")),
                                       resolver=resolver)
    assert [p.source for p in material.photos] == ["GOOGLE"]
    assert any("Exploration impossible" in e for e in material.errors)


async def test_phase_timeouts_are_noted_and_processing_continues(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    async def slow(*args: Any, **kwargs: Any) -> None:
        await asyncio.sleep(5)

    monkeypatch.setattr(site_media, "PHASE_TIMEOUT_S", 0.05)
    monkeypatch.setattr(site_media, "crawl_site", slow)
    monkeypatch.setattr(site_media, "_download", slow)
    raw = make_raw(photos=["https://lh3.googleusercontent.com/g1.jpg"])
    material, _ = await build_material(raw, "https://exemple.fr/", BIZ, llm=VisionLlm(), store=FakeStore(),
                                       http=client(site_transport(images_fixture(), "<html></html>")),
                                       resolver=resolver)
    assert material.photos == []
    assert any("Exploration" in e for e in material.errors) and any("Téléchargement" in e for e in material.errors)


async def test_team_photos_are_not_uploaded_nor_kept() -> None:
    raw = make_raw(photos=[])
    transport = site_transport(images_fixture(), '<html><img src="/a.jpg"><img src="/b.jpg"></html>')
    store = FakeStore()
    built, _ = await build_material(raw, "https://exemple.fr/", BIZ, llm=VisionLlm(kinds=["equipe", "vitrine"]),
                                    store=store, http=client(transport), resolver=resolver)
    assert [p.kind for p in built.photos] == ["vitrine"] and len([k for k in store.items if not k.endswith(('-800.webp', '-400.webp'))]) == 1
    assert select_photos(material([photo(0, kind="equipe")])).hero is None
