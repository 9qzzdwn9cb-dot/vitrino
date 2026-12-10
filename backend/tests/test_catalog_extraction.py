"""Étape 27 : produits d'un catalogue dont le nom n'est que dans aria-label / alt (sans réseau)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from agents.site_media import MAX_PRODUCTS, attach_product_images, select_products, verify_services
from core.layout import catalog_variant
from integrations.website import LinkRef, ParsedPage, choose_internal_pages, parse_page, score_link
from schemas.raw_business import MediaPhoto, RawService

BASE = "https://fleurs-demo.example.com/"
CDN = "https://d111111abcdef8.cloudfront.net/images/100000001"


def _card(name: str, price: str, n: int) -> str:
    href = f"/boutique-en-ligne/{name.replace(' ', '-')}-p{n}"
    return (
        f'<div class="cell"><a href="{href}" aria-label="{name}"><img class="product-gallery-img-grid" '
        f'src="{CDN}/{n}.jpg" alt="{name}" /></a><a href="{href}" aria-label="{name}"></a></div>'
        f'<div class="product-gallery-details-wrapper"><h4 class="product-gallery-text-detail">{price}</h4></div>'
    )


HTML = (
    '<html><body><nav><a href="/boutique-en-ligne/Bouquets-c100000001/">Bouquets</a>'
    '<a href="/boutique-en-ligne/Plantes-c100000002/">Plantes</a>'
    '<a href="/boutique-en-ligne/signIn">Connexion</a></nav><img src="/deco.jpg" alt="Décoration florale">'
    + _card("Bouquet 110", "36,00 €", 1)
    + _card("Bouquet 100", "59,00 €", 2)
    + _card("Orchidée blanche", "30,00 €", 3)
    + _card("Composition deuil", "85,00 €", 4)
    + '<a href="/x"><img src="/logo.png" alt="logo"></a></body></html>'
)


def test_noms_inseres_depuis_aria_label_sans_doublon() -> None:
    page = parse_page(HTML, BASE)
    assert "Bouquet 110 36,00 €" in page.text
    assert page.text.count("Bouquet 110") == 1
    assert "Bouquet 100 59,00 €" in page.text
    assert "Orchidée blanche 30,00 €" in page.text
    assert "Décoration florale" not in page.text  # alt d'une image hors lien : ignoré
    assert "logo" not in page.text.lower()  # libellé générique ignoré


def test_alt_utilise_sans_aria_label_et_borne() -> None:
    page = parse_page('<a href="/p"><img src="/a.jpg" alt="Tarte aux fraises"></a>', BASE)
    assert page.text == "Tarte aux fraises"
    long = "x" * 200
    assert parse_page(f'<a href="/p" aria-label="{long}"></a>', BASE).text == ""


def test_libelle_identique_a_la_navigation_ignore() -> None:
    page = parse_page('<a href="/a">Accueil</a><a href="/b" aria-label="Accueil"></a>', BASE)
    assert page.text.count("Accueil") == 1


def test_signin_exclu_et_categories_conservees() -> None:
    assert score_link("https://fleurs-demo.example.com/boutique-en-ligne/signIn", "Connexion") == 0
    for path in ("sign-in", "login", "logout", "register", "inscription", "checkout", "commande", "cart",
                 "panier", "compte", "account", "wishlist", "favoris"):
        assert score_link(f"https://fleurs-demo.example.com/boutique-en-ligne/{path}", "") == 0, path
    assert score_link("https://fleurs-demo.example.com/boutique-en-ligne/Bouquets-c100000001/", "Bouquets") > 0
    chosen = choose_internal_pages(parse_page(HTML, BASE))
    assert "https://fleurs-demo.example.com/boutique-en-ligne/Bouquets-c100000001/" in chosen
    assert not any("signIn" in u for u in chosen)
    assert isinstance(LinkRef(url="https://a.test/", text=""), LinkRef) and isinstance(
        ParsedPage(url=BASE, text=""), ParsedPage
    )


def _svc(name: str, price: str | None = None, image: bool = False) -> RawService:
    return RawService(name=name, price=price, image="https://s.test/p.webp" if image else None)


def test_selection_prix_requis_si_au_moins_trois() -> None:
    items = [_svc("Bouquets"), _svc("Plantes"), _svc("A1", "10 €"), _svc("B2", "11 €"), _svc("C3", "12 €")]
    assert [s.name for s in select_products(items)] == ["A1", "B2", "C3"]


def test_repli_sur_les_categories_sans_prix() -> None:
    items = [_svc("Bouquets"), _svc("Plantes"), _svc("A1", "10 €")]
    assert select_products(items) == items


def test_selection_max_12_photo_en_priorite_et_variete() -> None:
    items = [_svc(f"Bouquet {i}", f"{i} €", image=(i >= 10)) for i in range(100, 120)]
    items += [_svc("Orchidée blanche", "30 €"), _svc("Plante verte", "20 €"), _svc("Composition deuil", "85 €")]
    chosen = select_products(items)
    names = [s.name for s in chosen]
    assert len(chosen) == MAX_PRODUCTS
    assert {"Orchidée blanche", "Plante verte", "Composition deuil"} <= set(names)  # variété
    assert sum(1 for s in chosen if s.image) >= 5  # les photos passent d'abord dans leur famille
    assert names == [s.name for s in items if s.name in names]  # ordre d'origine
    assert select_products(items[:5]) == items[:5]


def _photo(alt: str, i: int) -> MediaPhoto:
    return MediaPhoto(url=f"https://s.test/{i}.webp", source="SITE", source_url=f"{CDN}/{i}.jpg", width=800,
                      height=600, quality=4, kind="produit", alt=alt, html_alt=alt)  # type: ignore[arg-type]


def test_chaine_complete_verification_photo_et_variante() -> None:
    page = parse_page(HTML, BASE)
    items: list[dict[str, Any]] = [
        {"name": "Bouquet 110", "price": "36,00 €", "description": None},
        {"name": "Bouquet 100", "price": "59,00 €", "description": None},
        {"name": "Orchidée blanche", "price": "30,00 €", "description": None},
        {"name": "Bouquet inventé", "price": "1 €", "description": None},
    ]
    services = verify_services(items, page.text)
    assert [s.name for s in services] == ["Bouquet 110", "Bouquet 100", "Orchidée blanche"]
    assert [s.price for s in services] == ["36,00 €", "59,00 €", "30,00 €"]
    photos = [_photo("Bouquet 110", 1), _photo("Bouquet 100", 2), _photo("Orchidée blanche", 3)]
    attached = {s.name: s.image for s in attach_product_images(services, photos)}
    assert str(attached["Bouquet 110"]) == "https://s.test/1.webp"
    assert str(attached["Bouquet 100"]) == "https://s.test/2.webp"
    config = SimpleNamespace(services_or_menu=attach_product_images(services, photos))
    assert catalog_variant(config) == "photo-cards"  # type: ignore[arg-type]


# --- Relecture de l'étape 27 ----------------------------------------------------------------------------------------


def test_ui_and_social_labels_never_inserted() -> None:
    from integrations.website import parse_page

    html = ('<a href="https://facebook.com/x" aria-label="Facebook"><img src="/fb.png" alt="Facebook"></a>'
            '<a href="/panier" aria-label="Panier"><img src="/c.png" alt=""></a>'
            '<a href="/menu" aria-label="Ouvrir le menu"><svg></svg></a>'
            '<a href="tel:+33478" aria-label="Appeler"><img src="/t.png" alt="Appeler"></a>'
            '<a href="/p/tarte" aria-label="Tarte citron"></a>'  # sans image : pas une carte produit
            '<a href="/p/eclair"><img src="/e.jpg" alt="Éclair café"></a><h4>3,50 €</h4>')
    text = parse_page(html, "https://boulange.fr/").text
    for word in ("Facebook", "Panier", "menu", "Appeler", "Tarte citron"):
        assert word not in text
    assert "Éclair café 3,50 €" in " ".join(text.split())


def test_sur_commande_pages_stay_candidates() -> None:
    from integrations.website import score_link

    assert score_link("https://x.fr/gateaux-sur-commande/", "Nos créations sur commande") > 0
    assert score_link("https://x.fr/commande/", "") == 0
    assert score_link("https://x.fr/boutique/mes-commandes", "") == 0
    assert score_link("https://x.fr/checkout", "Commander") == 0


def test_described_quote_items_kept_with_priced_products() -> None:
    from agents.site_media import select_products
    from schemas.raw_business import RawService

    items = [RawService(name=f"Produit {i}", price=f"{i},00 €", description=None, image=None) for i in range(1, 4)]
    items += [RawService(name="Bouquets", price=None, description=None, image=None),
              RawService(name="Mariage", price=None, description="Décoration florale sur devis.", image=None)]
    names = [s.name for s in select_products(items)]
    assert "Bouquets" not in names and "Mariage" in names and len(names) == 4
