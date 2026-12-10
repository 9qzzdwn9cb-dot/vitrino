"""Hunter : normalisation des données Google et rapprochement SIRET strict.

Les cas reproduisent des situations observées sur les vraies API (21/11/2026),
avec des noms fictifs : raison sociale différente de l'enseigne, galerie
commerciale (plusieurs entreprises à la même adresse), adresse en plage « 61-65 ».
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pytest

from agents.hunter import (
    address_key,
    addresses_match,
    build_raw_business,
    clean_review_text,
    company_legal,
    display_name,
    director_name,
    format_opening_hours,
    has_real_website,
    normalize_phone,
    pick_company,
    review_label,
    slugify,
    to_raw_reviews,
    unique_slug,
)
from integrations.apify_maps import MapsPlace, MapsReview
from tests.dnc_fakes import RpcMixin, digest_row

# --- Fabriques ----------------------------------------------------------------


def make_place(**overrides: Any) -> MapsPlace:
    item: dict[str, Any] = {
        "placeId": "ChIJ-test-1",
        "title": "Boulangerie du Marché",
        "categoryName": "Boulangerie",
        "categories": ["Boulangerie"],
        "address": "21 Rue des Lilas, 69009 Lyon, France",
        "street": "21 Rue des Lilas",
        "postalCode": "69009",
        "city": "Lyon",
        "countryCode": "FR",
        "phoneUnformatted": "+33954000000",
        "website": None,
        "totalScore": 4.5,
        "reviewsCount": 120,
        "openingHours": [
            {"day": "samedi", "hours": "06:00 to 13:00"},
            {"day": "dimanche", "hours": "Fermé"},
            {"day": "lundi", "hours": "06:00 to 19:15"},
            {"day": "mardi", "hours": "06:00 to 19:15"},
            {"day": "mercredi", "hours": "06:00 to 19:15"},
            {"day": "jeudi", "hours": "06:00 to 19:15"},
            {"day": "vendredi", "hours": "06:00 to 19:15"},
        ],
        "imageUrls": ["https://lh3.googleusercontent.com/p1=w1920-h1080-k-no", "https://lh3.googleusercontent.com/p2"],
        "reviews": [
            {"name": None, "stars": 5, "text": "⭐⭐⭐⭐⭐<br><br>Pain excellent &amp; accueil top.",
             "originalLanguage": "fr", "publishedAtDate": "2026-09-17T18:02:09.168Z"},
            {"name": None, "stars": 4, "text": "Very good bread", "originalLanguage": "en",
             "publishedAtDate": "2026-06-07T17:14:31.565Z"},
        ],
        "location": {"lat": 45.7700, "lng": 4.8000},
    }
    item.update(overrides)
    return MapsPlace.from_actor_item(item)


def etab(adresse: str, siret: str = "12312312700003", naf: str = "10.71C", **extra: Any) -> dict[str, Any]:
    return {"siret": siret, "adresse": adresse, "code_postal": "69009", "etat_administratif": "A",
            "activite_principale": naf, "latitude": None, "longitude": None, **extra}


def company(siren: str, nom: str, etabs: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    return {
        "siren": siren, "nom_complet": nom, "nom_raison_sociale": nom, "activite_principale": etabs[0]["activite_principale"],
        "matching_etablissements": etabs, "siege": {"adresse": "153 AVENUE DU PARC 69005 LYON"},
        "dirigeants": [{"type_dirigeant": "personne physique", "prenoms": "JEAN PIERRE", "nom": "EXEMPLE (EXEMPLE)"}],
        "opposition_diffusion_commerciale": False, "statut_diffusion": "O", **extra,
    }


# --- Normalisation -------------------------------------------------------------


def test_opening_hours_are_grouped_in_french() -> None:
    assert format_opening_hours(make_place().opening_hours) == [
        "Lun–Ven : 06h00 – 19h15",
        "Sam : 06h00 – 13h00",
        "Dim : fermé",
    ]


def test_reviews_are_cleaned_french_only_and_anonymous() -> None:
    reviews = to_raw_reviews(make_place().reviews)
    assert reviews == [
        {"author": "Avis Google · septembre 2026", "text": "⭐⭐⭐⭐⭐ Pain excellent & accueil top.", "rating": 5}
    ]


def test_review_text_and_label_helpers() -> None:
    assert clean_review_text("Super<br/>pain <b>frais</b>") == "Super pain frais"
    assert review_label(None) == "Avis Google"
    assert review_label(datetime(2026, 1, 3, tzinfo=timezone.utc)) == "Avis Google · janvier 2026"


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (None, False),
        ("https://www.facebook.com/boulangerie", False),
        ("https://instagram.com/x", False),
        ("https://boulangerie-marche.fr", True),
        ("boulangerie-marche.fr", True),
        ("javascript:alert(1)", False),
        ("mailto:contact@boulangerie.fr", False),
    ],
)
def test_real_website_detection(url: str | None, expected: bool) -> None:
    assert has_real_website(url) is expected


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("boulangerie henri gay", "Boulangerie Henri Gay"),
        ("BOULANGERIE DE LA GARE", "Boulangerie de la Gare"),
        ("l'épi d'or saint-jean", "L'Épi D'Or Saint-Jean"),
        ("Maison Peyrache", "Maison Peyrache"),  # casse mixte : inchangée
        ("Emma's coffee", "Emma's coffee"),
    ],
)
def test_display_name(title: str, expected: str) -> None:
    assert display_name(title) == expected


def test_phone_and_slug_normalization() -> None:
    assert normalize_phone("+33 9 54 00 00 00") == "+33954000000"
    assert normalize_phone("04 78 00 00 00") == "+33478000000"
    assert normalize_phone("") is None
    assert slugify("L’ épi d’or - Boulangerie-pâtissier") == "l-epi-d-or-boulangerie-patissier"
    taken = {"boulangerie-du-marche", "boulangerie-du-marche-lyon"}
    assert unique_slug("Boulangerie du Marché", "Lyon", taken) == "boulangerie-du-marche-lyon-2"


def test_address_keys() -> None:
    assert address_key("61-65 61 RUE BELLEVUE 69009 LYON") == address_key("61 Rue Bellevue 69009").__class__(
        frozenset({61, 65}), "RUE BELLEVUE", "69009"
    )
    assert addresses_match("15 Rue du Pr Exemple 69009", "15 RUE PROFESSEUR EXEMPLE 69009 LYON")
    assert addresses_match("21 Rue des Lilas 69009", "21 RUE DES LILAS 69009 LYON")
    assert not addresses_match("23 Rue des Lilas 69009", "21 RUE DES LILAS 69009 LYON")
    assert not addresses_match("21 Rue des Lilas 69009", "21 AVENUE DES LILAS 69009 LYON")


# --- Rapprochement SIRET ---------------------------------------------------------


def test_legal_name_differs_from_shop_name_but_address_matches() -> None:
    # Cas typique : enseigne Google ≠ raison sociale ; l'adresse d'établissement tranche.
    found = company("123123127", "BOULANGERIE DES LILAS", [etab("21 RUE DES LILAS 69009 LYON")])
    match, how = pick_company(make_place(), "boulangerie", [found], [])
    assert match is not None and match.establishment["siret"] == "12312312700003"
    assert how == "nom + adresse"


def test_same_name_elsewhere_is_rejected() -> None:
    other = company("111111111", "BOULANGERIE DU MARCHE", [etab("3 PLACE BELLECOUR 69009 LYON")])
    match, how = pick_company(make_place(), "boulangerie", [other], [])
    assert match is None and "introuvable" in how


def test_two_companies_at_same_address_is_ambiguous() -> None:
    a = company("111111111", "BOULANGERIE DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON", siret="11111111100011")])
    b = company("222222222", "MARCHE ET FILS", [etab("21 RUE DES LILAS 69009 LYON", siret="22222222200014")])
    match, how = pick_company(make_place(), "boulangerie", [a, b], [])
    assert match is None and "ambigu" in how


def test_address_fallback_requires_matching_activity_and_name() -> None:
    def boss(nom: str) -> list[dict[str, str]]:
        return [{"type_dirigeant": "personne physique", "prenoms": "ALEX", "nom": nom}]

    gallery = [  # galerie commerciale : plusieurs entreprises au même numéro
        company("111111111", "BOUCHERIE LE PALAIS", [etab("21 RUE DES LILAS 69009 LYON", naf="47.22Z")],
                dirigeants=boss("DURAND")),
        company("222222222", "SARL DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON", naf="10.71C")],
                dirigeants=boss("PETIT")),
        company("333333333", "BOULANGERIE BELLE EPOQUE", [etab("21 RUE DES LILAS 69009 LYON", naf="10.71C")],
                dirigeants=boss("BERNARD")),
    ]
    match, how = pick_company(make_place(), "boulangerie", [], gallery)
    assert match is not None and match.company["siren"] == "222222222"  # seul NAF boulangerie + mot « MARCHE »
    assert how == "adresse + activité + nom"


def test_address_fallback_without_name_overlap_is_rejected() -> None:
    gallery = [company("333333333", "L'EXCELLENCE", [etab("21 RUE DES LILAS 69009 LYON", naf="10.71B")])]
    match, _ = pick_company(make_place(title="Emma's coffee"), "boulangerie", [], gallery)
    assert match is None


def test_closed_establishment_or_other_postal_code_never_matches() -> None:
    closed = company("111111111", "BOULANGERIE DU MARCHE",
                     [etab("21 RUE DES LILAS 69009 LYON", etat_administratif="F")])
    elsewhere = company("222222222", "BOULANGERIE DU MARCHE",
                        [etab("21 RUE DES LILAS 69009 LYON", code_postal="69005")])
    assert pick_company(make_place(), "boulangerie", [closed, elsewhere], [])[0] is None


def test_gps_proximity_confirms_when_address_text_differs() -> None:
    near = company("111111111", "BOULANGERIE DU MARCHE",
                   [etab("CENTRE COMMERCIAL LES LILAS 69009 LYON", latitude="45.77010", longitude="4.80010")])
    far = company("222222222", "BOULANGERIE DU MARCHE",
                  [etab("CENTRE COMMERCIAL LES LILAS 69009 LYON", latitude="45.77300", longitude="4.80300")])
    assert pick_company(make_place(), "boulangerie", [near], [])[0] is not None
    assert pick_company(make_place(), "boulangerie", [far], [])[0] is None


# --- Mentions légales & RawBusiness -----------------------------------------------


def test_director_and_legal_block() -> None:
    found = company("123123127", "BOULANGERIE DES LILAS", [etab("21 RUE DES LILAS 69009 LYON")])
    assert director_name(found) == "Jean Exemple"
    match, _ = pick_company(make_place(), "boulangerie", [found], [])
    assert match is not None
    assert company_legal(match) == {
        "company_name": "BOULANGERIE DES LILAS",
        "siret": "12312312700003",
        "head_office_address": "153 AVENUE DU PARC 69005 LYON",
        "director": "Jean Exemple",
    }


def test_build_raw_business_is_valid_for_copywriter() -> None:
    found = company("123123127", "BOULANGERIE DES LILAS", [etab("21 RUE DES LILAS 69009 LYON")])
    match, _ = pick_company(make_place(), "boulangerie", [found], [])
    assert match is not None
    raw = build_raw_business(make_place(), "boulangerie", company_legal(match))

    assert raw.address == "21 Rue des Lilas, 69009 Lyon"
    assert raw.phone == "+33954000000"
    assert raw.google_place_id == "ChIJ-test-1"
    assert raw.postal_code == "69009"
    assert len(raw.photos) == 2 and raw.services == []
    assert [r.author for r in raw.reviews] == ["Avis Google · septembre 2026"]


def test_maps_place_tolerates_empty_values() -> None:
    place = MapsPlace.from_actor_item({"placeId": "x", "title": "T", "phoneUnformatted": "", "website": "",
                                       "reviews": None, "imageUrls": None, "reviewsCount": None})
    assert place.phone is None and place.website is None and place.reviews == [] and place.reviews_count == 0
    assert isinstance(MapsReview(), MapsReview)


def test_apify_cost_estimate_never_underestimates() -> None:
    from integrations.apify_maps import estimate_cost_usd

    place = make_place()  # 2 avis, 2 images
    # 0,0001 (démarrage) + 0,004 (lieu) + 2 x 0,0005 (avis) + 2 x 0,0005 (images) + 0,001 (filtre)
    assert estimate_cost_usd([place]) == pytest.approx(0.0071)
    assert estimate_cost_usd([]) == pytest.approx(0.0001)


# --- Opposition durable ------------------------------------------------------------


async def test_run_hunter_ignores_opted_out_phone_and_siren(monkeypatch: pytest.MonkeyPatch) -> None:
    import agents.hunter as hunter
    from core.agents import AgentProfile

    class Settings:
        apify_api_token = type("T", (), {"get_secret_value": lambda self: "t"})()
        apify_gmaps_actor_id, hunter_max_charge_usd = "a", 1.0
        pagespeed_api_key, pagespeed_max_score = None, 50
        brand_token = "Vitro"

    class Result:
        cost_usd = 0.0
        places = [make_place(placeId="p1", phoneUnformatted="+33600000001"),
                  make_place(placeId="p2", phoneUnformatted="+33600000002", title="Autre"),
                  make_place(placeId="p3", phoneUnformatted="+33600000003", title="Tiers")]

    async def fake_search(**_: Any) -> Result:
        return Result()

    async def fake_qualify(place: MapsPlace, niche: str, *_: Any) -> Any:
        from types import SimpleNamespace

        siret = "11122233300011" if place.place_id == "p2" else "99988877700011"
        raw = SimpleNamespace(name=place.title, city="Lyon", phone=normalize_phone(place.phone), address="x",
                              legal=SimpleNamespace(siret=siret), google_place_id=place.place_id, model_dump=lambda mode="json": {})
        return raw, None, None, "VERIFIED"

    class Q:
        def __init__(self, db: "Db", table: str) -> None:
            self.db, self.table_name, self.rows = db, table, None

        def select(self, *_: Any) -> "Q": return self
        def eq(self, *_: Any) -> "Q": return self
        def order(self, *_: Any) -> "Q": return self
        def range(self, *_: Any) -> "Q": return self
        def insert(self, row: Any) -> "Q":
            self.rows = row
            return self

        async def execute(self) -> Any:
            if self.rows is not None and self.table_name == "businesses":
                self.db.inserted.append(self.rows)
            data = {"businesses": [], "do_not_contact": [
                digest_row(siren=None, phone="600000001", reason="CONTACTED"),
                digest_row(siren="111222333", phone=None, reason="OPT_OUT")]}.get(self.table_name, [])
            return type("R", (), {"data": data})()

    class Db(RpcMixin):
        def __init__(self) -> None:
            self.inserted: list[Any] = []

        def table(self, name: str) -> Q: return Q(self, name)

    async def fake_profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="HUNTER", display_name="Hunter")

    monkeypatch.setattr(hunter, "get_settings", lambda: Settings())
    monkeypatch.setattr(hunter, "search_places", fake_search)
    monkeypatch.setattr(hunter, "_qualify", fake_qualify)
    monkeypatch.setattr(hunter, "get_agent_profile", fake_profile)
    db = Db()
    report = await hunter.run_hunter("boulangerie", "Lyon", 10, db=db)  # type: ignore[arg-type]
    assert len(report.saved) == 1 and len(db.inserted) == 1
    assert db.inserted[0]["phone"].endswith("0003")
    assert sum(s["reason"] == "liste d'opposition (STOP ou déjà contacté)" for s in report.skipped) == 2


async def test_run_hunter_skips_place_id_in_do_not_contact(monkeypatch: pytest.MonkeyPatch) -> None:
    """Un établissement CONTACTED (place_id seul, sans téléphone ni SIREN) est écarté dès la recherche."""
    import agents.hunter as hunter
    from core.agents import AgentProfile

    class Settings:
        apify_api_token = type("T", (), {"get_secret_value": lambda self: "t"})()
        apify_gmaps_actor_id, hunter_max_charge_usd = "a", 1.0
        pagespeed_api_key, pagespeed_max_score = None, 50
        brand_token = "Vitro"

    class Result:
        cost_usd = 0.0
        places = [make_place(placeId="p1", phoneUnformatted="+33600000001"),
                  make_place(placeId="p2", phoneUnformatted="+33600000002", title="Autre")]

    async def fake_search(**_: Any) -> Result:
        return Result()

    async def fake_qualify(place: MapsPlace, niche: str, *_: Any) -> Any:
        return "non qualifié"

    class Q:
        def __init__(self, table: str) -> None:
            self.table_name = table

        def select(self, *_: Any) -> "Q": return self
        def eq(self, *_: Any) -> "Q": return self
        def order(self, *_: Any) -> "Q": return self
        def range(self, *_: Any) -> "Q": return self
        def insert(self, *_: Any) -> "Q": return self

        async def execute(self) -> Any:
            data = [digest_row(siren=None, siret=None, place_id="p1", phone=None, reason="CONTACTED")] \
                if self.table_name == "do_not_contact" else []
            return type("R", (), {"data": data})()

    class Db(RpcMixin):
        def table(self, name: str) -> Q: return Q(name)

    async def fake_profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="HUNTER", display_name="Hunter")

    monkeypatch.setattr(hunter, "get_settings", lambda: Settings())
    monkeypatch.setattr(hunter, "search_places", fake_search)
    monkeypatch.setattr(hunter, "_qualify", fake_qualify)
    monkeypatch.setattr(hunter, "get_agent_profile", fake_profile)
    report = await hunter.run_hunter("boulangerie", "Lyon", 10, db=Db())  # type: ignore[arg-type]
    reasons = {s["reason"] for s in report.skipped}
    assert "liste d'opposition (STOP ou déjà contacté)" in reasons
    assert sum(s["reason"] == "liste d'opposition (STOP ou déjà contacté)" for s in report.skipped) == 1


def test_unique_slug_never_returns_a_reserved_subdomain() -> None:
    assert unique_slug("QG", "Lyon", set()) == "qg-lyon"
    assert unique_slug("Mail", "Nice", set()) == "mail-nice"
    assert unique_slug("API", "Pau", {"api-pau"}) == "api-pau-2"
    assert unique_slug("WWW", "Brest", set()) == "www-brest"


def test_unique_slug_reserves_every_technical_subdomain() -> None:
    from agents.hunter import RESERVED_SLUGS

    for reserved in ("origine", "cname", "admin", "app", "status", "staging", "preview", "demo", "www2"):
        assert reserved in RESERVED_SLUGS
        assert unique_slug(reserved, "Lyon", set()) == f"{reserved}-lyon"
