"""Plus de vraies photos (09/12/2026, choix A) : 12 photos Google avec leur auteur, photos du propriétaire d'abord,
photos de clients en complément (2 au plus), une photo par prestation quand le LLM en trouve une et que le code
l'accepte. Aucun appel à Apify ni à Gemini."""

from __future__ import annotations

from typing import Any

from agents.copywriter import DraftServicePhoto, attach_service_photos, assemble_site_config, CopyDraft
from agents.hunter import build_raw_business
from core.layout import catalog_variant, choose_sections
from integrations.apify_maps import is_owner_author, place_photos
from schemas.raw_business import MediaPhoto, SiteMaterial
from schemas.site_config import SiteConfig
from tests.test_apify_abort import FakeClient, search
from tests.test_copywriter import make_raw
from tests.test_hunter import make_place

G = "https://lh3.googleusercontent.com/"
LEGAL = {"company_name": "Marché SAS", "siret": "90000001000018", "head_office_address": "21 Rue des Lilas, Lyon"}


# --- Apify : auteur des photos --------------------------------------------------------------------------------------


async def test_search_asks_twelve_photos_with_authors() -> None:
    client = FakeClient()
    await search(client)
    run_input = client.start_kwargs["run_input"]
    assert run_input["maxImages"] == 12 and run_input["scrapeImageAuthors"] is True


def test_owner_author_matches_business_name_loosely_but_not_short_names() -> None:
    assert is_owner_author("Boulangerie du Marché", "Boulangerie du Marché")
    assert is_owner_author("A.S Coiffure", "AS Coiffure")
    assert is_owner_author("Boulangerie du Marche", "Boulangerie du Marché - Lyon 9")
    assert not is_owner_author("Julie M.", "Boulangerie du Marché")
    assert not is_owner_author(None, "Boulangerie du Marché")
    assert not is_owner_author("Bo", "Boulangerie Demo")  # nom trop court : jamais une correspondance partielle
    assert not is_owner_author("Stéphanie", "Chez Stéphanie")  # un client prénommé comme le commerce
    assert not is_owner_author("Stéphanie Martin", "Chez Stéphanie")  # auteur plus long que le nom de la fiche
    assert not is_owner_author("Chez", "Chez Stéphanie")
    assert not is_owner_author("Salon S", "Salon Sandrine Coiffure Lyon")  # moins de 60 % du nom


def test_place_photos_owner_first_dedup_and_https_only() -> None:
    place = make_place(
        title="Boulangerie du Marché",
        imageUrls=[G + "c1", G + "o1", "http://x/insecure"],
        images=[
            {"imageUrl": G + "c1", "authorName": "Julie M."},
            {"imageUrl": G + "o1", "authorName": "Boulangerie du Marché"},
            {"imageUrl": G + "c2", "authorName": "Marc"},
            {"imageUrl": G + "o2", "authorName": "Boulangerie du Marché"},
        ],
    )
    assert place_photos(place) == [(G + "o1", True), (G + "o2", True), (G + "c1", False), (G + "c2", False)]


def test_unexpected_images_format_is_ignored_not_fatal() -> None:
    place = make_place(images=["x", {"imageUrl": 3}, None, {"imageUrl": G + "ok", "authorName": 7},
                               {"imageUrl": G + "o", "authorName": "Boulangerie du Marché"}])
    assert [i.image_url for i in place.images] == [G + "o"]
    assert make_place(images="pas une liste").images == []


def test_place_photos_without_authors_counts_all_as_clients() -> None:
    assert all(not owner for _, owner in place_photos(make_place()))


def test_hunter_keeps_twelve_photos_and_owner_list_without_author_names() -> None:
    images = [{"imageUrl": f"{G}o{i}", "authorName": "Boulangerie du Marché"} for i in range(3)] + [
        {"imageUrl": f"{G}c{i}", "authorName": f"Client {i}"} for i in range(15)]
    raw = build_raw_business(make_place(images=images, imageUrls=[]), "boulangerie", LEGAL)
    assert len(raw.photos) == 12 and raw.photos[:3] == [f"{G}o{i}" for i in range(3)]
    assert raw.owner_photos == [f"{G}o{i}" for i in range(3)]
    assert "Client" not in raw.model_dump_json()  # le nom des auteurs n'est jamais enregistré


# --- Photo par prestation ------------------------------------------------------------------------------------------


def media(i: int, kind: str = "produit", by_owner: bool = True) -> MediaPhoto:
    return MediaPhoto.model_validate({
        "url": f"https://s.test/p{i}.webp", "source": "GOOGLE", "source_url": f"{G}{i}", "width": 800, "height": 600,
        "quality": 4, "kind": kind, "alt": f"Photo {i}", "by_owner": by_owner})


def picks(*pairs: tuple[int, int]) -> list[DraftServicePhoto]:
    return [DraftServicePhoto(service_index=s, photo_id=p) for s, p in pairs]


def test_attach_needs_three_illustrated_services_else_keeps_gallery() -> None:
    services = [{"name": n, "price": None, "description": None} for n in ("Pains", "Brioches", "Biscuits")]
    gallery = [media(i) for i in range(5)]
    same, kept = attach_service_photos(services, gallery, picks((0, 1), (1, 2)), {0, 1, 2, 3, 4})
    assert same == services and kept == gallery  # 2 seulement : rien n'est appliqué

    done, rest = attach_service_photos(services, gallery, picks((0, 1), (1, 2), (2, 3)), {0, 1, 2, 3, 4})
    assert [s["image"] for s in done] == ["https://s.test/p1.webp", "https://s.test/p2.webp", "https://s.test/p3.webp"]
    assert [p.url for p in rest] == ["https://s.test/p0.webp", "https://s.test/p4.webp"]


def test_attach_rejects_unknown_reused_disallowed_and_already_illustrated() -> None:
    services = [{"name": "A", "image": "https://s.test/old.webp"}, {"name": "B"}, {"name": "C"}, {"name": "D"}]
    gallery = [media(i) for i in range(4)]
    out, _ = attach_service_photos(
        services, gallery, picks((0, 0), (1, 1), (2, 1), (3, 9), (9, 2), (3, 3), (2, 2)), {1, 2})
    # A garde son image ; B <- 1 ; C : 1 déjà prise puis 2 acceptée ; D : 9 inconnue, 3 non proposée.
    assert [s.get("image") for s in out] == [
        "https://s.test/old.webp", "https://s.test/p1.webp", "https://s.test/p2.webp", None]


def test_assembled_site_shows_photo_cards_without_prices() -> None:
    photos = [media(i, "ambiance" if i == 0 else "produit") for i in range(6)]
    material = SiteMaterial(extracted_at="2026-12-09T10:00:00Z", photos=photos)
    raw = make_raw(services=[], material=material)
    draft = CopyDraft.model_validate({
        "theme": {"primaryColor": "#7A3E12", "secondaryColor": "#FFF6EC", "fontStyle": "classic"},
        "headline": "Pains au levain cuits chaque matin", "subheadline": "Une boulangerie de quartier.",
        "ctaText": "Appeler", "suggestedServices": [
            {"name": "Les pains", "description": "Au levain."}, {"name": "Les brioches", "description": "Moelleuses."},
            {"name": "Les tartes", "description": "De saison."}],
        "servicePhotos": [{"serviceIndex": 0, "photoId": 0}, {"serviceIndex": 1, "photoId": 1},
                          {"serviceIndex": 2, "photoId": 2}],
    })
    config = SiteConfig.model_validate(assemble_site_config(raw, draft, seed="boulangerie-demo"))
    assert sum(1 for item in config.services_or_menu if item.image) == 3
    assert catalog_variant(config) == "photo-cards"
    shown = {str(item.image) for item in config.services_or_menu if item.image}
    assert not shown & {str(g.url) for g in config.gallery}  # jamais deux fois la même photo


def test_quote_request_still_follows_missing_prices_for_craft_with_photo_cards() -> None:
    photos = [media(i, "realisation") for i in range(6)]
    services = [{"name": f"Chantier {i}", "image": f"https://s.test/r{i}.webp"} for i in range(3)]
    config: dict[str, Any] = {
        "theme": {"primaryColor": "#7A3E12", "secondaryColor": "#FFF6EC", "fontStyle": "classic"},
        "hero": {"headline": "Menuiserie", "subheadline": "Sur mesure.", "ctaText": "Appeler",
                 "ctaLink": "tel:+33465710000", "heroImage": str(photos[0].url)},
        "socialProof": {"rating": 4.5, "reviewCount": 10, "featuredReviews": []},
        "servicesOrMenu": services,
        "gallery": [],
        "practicalInfo": {"hours": ["Lun–Ven"], "address": "1 rue A, Lyon",
                         "googleMapsEmbedUrl": "https://www.google.com/maps?q=1+rue+A&output=embed"},
        "legal": {"companyName": "M SAS", "siret": "90000001000018", "address": "1 rue A, Lyon", "contact": "+33465710000"},
    }
    kinds = [s.type for s in choose_sections(config, "bold-craft", "seed")]
    assert "quote_request" in kinds and kinds[kinds.index("catalog") + 1] == "quote_request"


async def test_build_material_marks_owner_photos() -> None:
    import httpx

    from agents.site_media import build_material
    from tests.test_site_media import BIZ, FakeStore, VisionLlm, client, noise, resolver

    raw = make_raw(photos=[G + "o1.jpg", G + "c1.jpg"], owner_photos=[G + "o1.jpg"], website=None)

    def handler(request: httpx.Request) -> httpx.Response:
        seed = 1 if request.url.path.endswith("o1.jpg") else 2
        return httpx.Response(200, content=noise(seed=seed), headers={"content-type": "image/jpeg"})

    material, _ = await build_material(raw, None, BIZ, llm=VisionLlm(), store=FakeStore(),
                                       http=client(httpx.MockTransport(handler)), resolver=resolver)
    owners = {p.source_url: p.by_owner for p in material.photos}
    assert owners == {G + "o1.jpg": True, G + "c1.jpg": False}


def test_refresh_script_updates_only_photos_and_validates() -> None:
    from scripts.refresh_google_photos import updated_raw

    raw = make_raw().model_dump(mode="json")
    place = make_place(images=[{"imageUrl": G + "o1", "authorName": "Boulangerie du Marché"},
                               {"imageUrl": G + "c1", "authorName": "Léa"}], imageUrls=[])
    new = updated_raw(raw, place)
    assert new is not None and new["photos"] == [G + "o1", G + "c1"] and new["owner_photos"] == [G + "o1"]
    changed = ("photos", "owner_photos", "reviews", "review_count")
    assert {k: v for k, v in new.items() if k not in changed} == {k: v for k, v in raw.items() if k not in changed}
    assert len(new["reviews"]) == 1 and "Pain excellent" in new["reviews"][0]["text"]  # avis relus, français seuls
    no_reviews = updated_raw(raw, make_place(images=[], imageUrls=[G + "x"], reviews=[]))
    assert no_reviews is not None and no_reviews["reviews"] == raw["reviews"]  # jamais d'avis effacés
    assert updated_raw(raw, make_place(images=[], imageUrls=[], reviews=[])) is None


async def test_fetch_place_photos_asks_authors_and_thirty_reviews() -> None:
    import pytest

    from integrations.apify_maps import fetch_place_photos

    client = FakeClient()
    await fetch_place_photos(token="t", actor_id="a", place_ids=["ChIJx"], client=client)
    run_input = client.start_kwargs["run_input"]
    assert run_input["placeIds"] == ["ChIJx"] and run_input["maxReviews"] == 30 and run_input["scrapeImageAuthors"]
    assert run_input["scrapeReviewsPersonalData"] is False
    with pytest.raises(ValueError):
        await fetch_place_photos(token="t", actor_id="a", place_ids=[f"p{i}" for i in range(11)], client=client)


async def test_apify_charge_cap_never_below_apify_minimum() -> None:
    """Apify refuse un plafond < 0,50 $ (erreur 400 du 09/12/2026) : le plafond envoyé est relevé à ce minimum."""
    from decimal import Decimal

    from integrations.apify_maps import fetch_place_photos, search_places

    client = FakeClient()
    await fetch_place_photos(token="t", actor_id="a", place_ids=["ChIJx"], max_charge_usd=0.30, client=client)
    assert client.start_kwargs["max_total_charge_usd"] == Decimal("0.5")
    client = FakeClient()
    await search_places(token="t", actor_id="a", query="q", location="l", max_places=1, max_charge_usd=0.10, client=client)
    assert client.start_kwargs["max_total_charge_usd"] == Decimal("0.5")
    client = FakeClient()
    await search_places(token="t", actor_id="a", query="q", location="l", max_places=1, max_charge_usd=0.90, client=client)
    assert client.start_kwargs["max_total_charge_usd"] == Decimal("0.9")
