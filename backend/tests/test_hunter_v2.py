"""Hunter v2 : score de vendabilité, SIRET vérifié / à vérifier, liens de réservation, garde-fous SMS."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from postgrest.exceptions import APIError

from agents.copywriter import assemble_site_config, primary_action
from agents.hunter import (
    SELLABILITY_THRESHOLD,
    HunterError,
    build_raw_business,
    company_legal,
    establishment_matches,
    pick_company,
    sellability_score,
)
from core.booking import booking_cta_text, booking_url
from core.phone import is_mobile
from integrations.apify_maps import MapsPlace
from integrations.website import ParsedPage, LinkRef, find_booking_url
from tests.test_api import AUTH_HEADERS, configure_test_secret, make_test_client  # noqa: F401 — fixture autouse
from tests.test_copywriter import FakeLlm, make_draft, make_raw
from tests.test_hunter import company, etab, make_place

MOBILE = "+33612345678"


def scored(**overrides: Any) -> MapsPlace:
    base: dict[str, Any] = {"phoneUnformatted": MOBILE, "reviewsCount": 21, "totalScore": 4.2, "imagesCount": 3}
    base.update(overrides)
    return make_place(**base)


# --- Téléphone -----------------------------------------------------------------


@pytest.mark.parametrize("phone,expected", [
    ("+33612345678", True), ("+33712345678", True), ("+33465710000", False), ("+33954000000", False),
    ("+447911123456", False), ("+3361234567", False), ("", False), (None, False),
])
def test_is_mobile(phone: str | None, expected: bool) -> None:
    assert is_mobile(phone) is expected


# --- Score -----------------------------------------------------------------------


def test_score_maximum_and_threshold() -> None:
    assert sellability_score(scored(), True) == 100
    assert SELLABILITY_THRESHOLD == 70


def test_score_each_criterion_weight() -> None:
    assert sellability_score(scored(), False) == 70  # sans le critère site : 25 + 15 + 10 + 20
    assert sellability_score(scored(phoneUnformatted="+33465710000"), True) == 75  # fixe : -25
    assert sellability_score(scored(reviewsCount=20), True) == 85  # 20 avis : pas « plus de 20 »
    assert sellability_score(scored(reviewsCount=21), True) == 100
    assert sellability_score(scored(totalScore=4.19), True) == 90
    assert sellability_score(scored(totalScore=4.2), True) == 100
    assert sellability_score(scored(totalScore=None), True) == 90
    assert sellability_score(scored(imagesCount=2), True) == 80
    assert sellability_score(scored(imagesCount=3), True) == 100


def test_score_of_empty_listing() -> None:
    bare = make_place(phoneUnformatted="+33465710000", reviewsCount=0, totalScore=None, imagesCount=0)
    assert sellability_score(bare, False) == 0
    assert sellability_score(bare, True) == 30


def test_images_count_parsed_and_null_is_zero() -> None:
    assert MapsPlace.from_actor_item({"placeId": "x", "title": "T", "imagesCount": 595}).images_count == 595
    assert MapsPlace.from_actor_item({"placeId": "x", "title": "T", "imagesCount": None}).images_count == 0
    assert MapsPlace.from_actor_item({"placeId": "x", "title": "T"}).images_count == 0


# --- Liens de réservation ------------------------------------------------------------


@pytest.mark.parametrize("url", [
    "https://www.planity.com/boulangerie-x-69009-lyon",
    "https://www.doctolib.fr/osteopathe/lyon/jean-dupont",
    "https://www.treatwell.fr/salon/x/",
    "https://bookings.zenchef.com/results?rid=123",
    "https://www.thefork.fr/restaurant/x-r123",
    "https://www.lafourchette.com/restaurant/x/123",
])
def test_booking_url_recognizes_partners(url: str) -> None:
    assert booking_url(url) == url


def test_booking_url_strips_tracking_and_upgrades_http() -> None:
    assert booking_url("http://www.planity.com/x?utm_source=google&utm_medium=cpc&fbclid=1#top") == \
        "https://www.planity.com/x"
    assert booking_url("https://bookings.zenchef.com/results?rid=123&utm_campaign=a") == \
        "https://bookings.zenchef.com/results?rid=123"


@pytest.mark.parametrize("url", [
    None, "", "https://www.google.com/maps/reserve/v/dine/c/abc", "https://evil-planity.com/x",
    "https://planity.com.evil.fr/x", "https://boulangerie.fr", "javascript:alert(1)", "ftp://planity.com/x",
    "https://user:pw@planity.com/x", "https://planity.com:8443/x",
])
def test_booking_url_rejects_everything_else(url: str | None) -> None:
    assert booking_url(url) is None


def test_booking_cta_text_depends_on_partner() -> None:
    assert booking_cta_text("https://www.planity.com/x") == "Prendre rendez-vous"
    assert booking_cta_text("https://www.doctolib.fr/x") == "Prendre rendez-vous"
    assert booking_cta_text("https://bookings.zenchef.com/x") == "Réserver une table"
    assert booking_cta_text("https://www.thefork.fr/x") == "Réserver une table"


def test_hunter_extracts_booking_from_website_only() -> None:
    legal = {"company_name": "X", "siret": "12312312700003", "head_office_address": "x", "director": None}
    raw = build_raw_business(make_place(website="https://www.planity.com/x?utm_source=g"), "coiffeur", legal)
    assert raw.external_booking_url == "https://www.planity.com/x" and raw.website == "https://www.planity.com/x?utm_source=g"
    google = make_place(website=None, reserveTableUrl="https://www.google.com/maps/reserve/v/dine/c/abc")
    assert build_raw_business(google, "restaurant", legal).external_booking_url is None


def test_find_booking_url_takes_first_partner_link() -> None:
    pages = [
        ParsedPage(url="https://a.fr", text="", links=[LinkRef("https://a.fr/contact", "c"),
                                                       LinkRef("https://www.doctolib.fr/x?utm_a=1", "RDV")]),
        ParsedPage(url="https://a.fr/b", text="", links=[LinkRef("https://www.planity.com/y", "RDV")]),
    ]
    assert find_booking_url(pages) == "https://www.doctolib.fr/x"
    assert find_booking_url([ParsedPage(url="https://a.fr", text="")]) is None


# --- Action principale du site ------------------------------------------------------------


def test_primary_action_prefers_booking_over_phone() -> None:
    assert primary_action(make_raw())[0] == "tel:+33465710000"
    raw = make_raw(external_booking_url="https://www.planity.com/x")
    assert primary_action(raw) == ("https://www.planity.com/x", "réservation en ligne")


def test_primary_action_uses_site_booking_without_overriding_hunter() -> None:
    from schemas.raw_business import SiteMaterial

    material = SiteMaterial(extracted_at="2026-11-24T10:00:00Z", booking_url="https://www.doctolib.fr/old")
    assert primary_action(make_raw(material=material))[0] == "https://www.doctolib.fr/old"
    both = make_raw(material=material, external_booking_url="https://www.planity.com/x")
    assert primary_action(both)[0] == "https://www.planity.com/x"


def test_cta_text_is_set_by_code_when_booking() -> None:
    from agents.copywriter import CopyDraft

    draft = CopyDraft.model_validate_json(make_draft())  # le LLM propose « Appeler »
    cfg = assemble_site_config(make_raw(external_booking_url="https://www.planity.com/x"), draft)
    assert cfg["hero"]["ctaLink"] == "https://www.planity.com/x" and cfg["hero"]["ctaText"] == "Prendre rendez-vous"
    table = assemble_site_config(make_raw(external_booking_url="https://bookings.zenchef.com/r?rid=1"), draft)
    assert table["hero"]["ctaText"] == "Réserver une table"
    assert assemble_site_config(make_raw(), draft)["hero"]["ctaText"] == "Appeler"  # sans réservation : texte du LLM


# --- SIRET -----------------------------------------------------------------------------------


def test_street_match_is_verified_and_gps_only_is_to_verify() -> None:
    street = company("111111111", "BOULANGERIE DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON")])
    match, _ = pick_company(make_place(), "boulangerie", [street], [])
    assert match is not None and match.siret_status == "VERIFIED"

    gps = company("111111111", "BOULANGERIE DU MARCHE",
                  [etab("CENTRE COMMERCIAL LES LILAS 69009 LYON", latitude="45.77010", longitude="4.80010")])
    match, how = pick_company(make_place(), "boulangerie", [gps], [])
    assert match is not None and match.siret_status == "TO_VERIFY" and "SIRET à vérifier" in how


def test_establishment_match_kind() -> None:
    place = make_place()
    assert establishment_matches(place, etab("21 RUE DES LILAS 69009 LYON")) == "STREET"
    assert establishment_matches(place, etab("AILLEURS 69009 LYON", latitude="45.77010", longitude="4.80010")) == "GPS"
    assert establishment_matches(place, etab("AILLEURS 69009 LYON")) is None
    assert establishment_matches(place, etab("21 RUE DES LILAS 69005 LYON", code_postal="69005")) is None


def test_street_match_wins_over_gps_within_a_company() -> None:
    both = company("111111111", "BOULANGERIE DU MARCHE", [
        etab("CENTRE COMMERCIAL 69009 LYON", siret="11111111100011", latitude="45.77010", longitude="4.80010"),
        etab("21 RUE DES LILAS 69009 LYON", siret="11111111100029"),
    ])
    match, _ = pick_company(make_place(), "boulangerie", [both], [])
    assert match is not None and match.establishment["siret"] == "11111111100029" and match.siret_status == "VERIFIED"


def test_address_fallback_with_naf_and_name_is_verified() -> None:
    gallery = [company("222222222", "SARL DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON", naf="10.71C")])]
    match, how = pick_company(make_place(), "boulangerie", [], gallery)
    assert match is not None and match.siret_status == "VERIFIED" and how == "adresse + activité + nom"
    assert company_legal(match)["siret"] == "12312312700003"


def test_ambiguous_or_missing_siret_is_still_rejected() -> None:
    a = company("111111111", "BOULANGERIE DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON", siret="11111111100011")])
    b = company("222222222", "MARCHE ET FILS", [etab("CENTRE 69009 LYON", siret="22222222200014",
                                                     latitude="45.77010", longitude="4.80010")])
    assert pick_company(make_place(), "boulangerie", [a, b], [])[0] is None
    assert pick_company(make_place(), "boulangerie", [], [])[0] is None


# --- Hunter : enregistrement et génération automatique --------------------------------------------------


class _Q:
    def __init__(self, db: _Db, table: str) -> None:
        self.db, self.table_name, self.row = db, table, None

    def select(self, *_: Any) -> _Q: return self
    def eq(self, *_: Any) -> _Q: return self
    def order(self, *_: Any) -> _Q: return self
    def range(self, *_: Any) -> _Q: return self

    def insert(self, row: Any) -> _Q:
        self.row = row
        return self

    async def execute(self) -> Any:
        if self.row is not None and self.table_name == "businesses":
            if self.db.missing_columns:
                raise APIError({"code": "PGRST204", "message": "Could not find the 'siret_status' column"})
            self.db.inserted.append(self.row)
        if self.row is not None and self.table_name == "agent_tasks":
            self.db.tasks.append(self.row)
        return SimpleNamespace(data=[])


class _Db:
    def __init__(self, missing_columns: bool = False) -> None:
        self.inserted: list[dict[str, Any]] = []
        self.tasks: list[dict[str, Any]] = []
        self.missing_columns = missing_columns

    def table(self, name: str) -> _Q: return _Q(self, name)


async def _run_hunter(monkeypatch: pytest.MonkeyPatch, places: list[MapsPlace], db: _Db, *, generate: bool,
                      statuses: dict[str, str] | None = None) -> tuple[Any, list[str]]:
    import agents.copywriter as copywriter
    import agents.hunter as hunter
    from core.agents import AgentProfile

    settings = SimpleNamespace(
        apify_api_token=SimpleNamespace(get_secret_value=lambda: "t"), apify_gmaps_actor_id="a",
        hunter_max_charge_usd=1.0, pagespeed_api_key=None, pagespeed_max_score=35, brand_token="Vitro")

    async def fake_search(**_: Any) -> Any:
        return SimpleNamespace(cost_usd=0.0, places=places)

    async def fake_qualify(place: MapsPlace, niche: str, *_: Any) -> Any:
        raw = SimpleNamespace(name=place.title, city="Lyon", phone=place.phone, address="x", google_place_id=place.place_id,
                              legal=SimpleNamespace(siret=f"{abs(hash(place.place_id)) % 10**9:09d}00011"),
                              model_dump=lambda mode="json": {})
        return raw, None, None, (statuses or {}).get(place.place_id, "VERIFIED")

    async def fake_profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="HUNTER", display_name="Hunter")

    async def no_dnc(*_: Any, **__: Any) -> Any:
        from core.dnc import DoNotContact

        return DoNotContact()

    generated: list[str] = []

    async def fake_copywriter(slug: str, **_: Any) -> Any:
        generated.append(slug)
        return SimpleNamespace(usage=SimpleNamespace(cost_usd=0.01))

    monkeypatch.setattr(hunter, "get_settings", lambda: settings)
    monkeypatch.setattr(hunter, "search_places", fake_search)
    monkeypatch.setattr(hunter, "_qualify", fake_qualify)
    monkeypatch.setattr(hunter, "get_agent_profile", fake_profile)
    monkeypatch.setattr(hunter, "load_do_not_contact", no_dnc)
    monkeypatch.setattr(copywriter, "run_copywriter", fake_copywriter)
    report = await hunter.run_hunter("boulangerie", "Lyon", 10, generate=generate, db=db)  # type: ignore[arg-type]
    return report, generated


def _places() -> list[MapsPlace]:
    strong = make_place(placeId="p-strong", title="Forte", phoneUnformatted=MOBILE, reviewsCount=120, totalScore=4.6,
                        imagesCount=54)
    weak = make_place(placeId="p-weak", title="Faible", phoneUnformatted="+33612345679", reviewsCount=5,
                      totalScore=3.9, imagesCount=1)
    return [strong, weak]


async def test_hunter_stores_score_and_generates_only_above_threshold(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _Db()
    report, generated = await _run_hunter(monkeypatch, _places(), db, generate=True)
    by_name = {row["name"]: row for row in db.inserted}
    assert by_name["Forte"]["sellability_score"] == 100 and by_name["Faible"]["sellability_score"] == 55
    assert by_name["Forte"]["siret_status"] == "VERIFIED"
    assert generated == ["forte"] and report.generated == ["forte"]
    assert report.not_generated == [{"slug": "faible", "score": 55, "reason": "score 55/100 < 70"}]
    payload = report.as_payload()
    assert payload["scores"] == {"forte": 100, "faible": 55} and payload["not_generated"] == report.not_generated
    assert db.tasks[0]["payload"]["scores"] == {"forte": 100, "faible": 55}


async def test_hunter_without_generate_does_not_generate(monkeypatch: pytest.MonkeyPatch) -> None:
    report, generated = await _run_hunter(monkeypatch, _places(), _Db(), generate=False)
    assert generated == [] and report.not_generated == [] and len(report.saved) == 2


async def test_hunter_records_siret_to_verify(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _Db()
    report, _ = await _run_hunter(monkeypatch, _places(), db, generate=False, statuses={"p-weak": "TO_VERIFY"})
    assert {r["name"]: r["siret_status"] for r in db.inserted} == {"Forte": "VERIFIED", "Faible": "TO_VERIFY"}
    assert report.siret_to_verify == ["faible"] and report.as_payload()["siret_to_verify"] == ["faible"]


async def test_hunter_fails_clearly_when_migration_011_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(HunterError, match="migration 011"):
        await _run_hunter(monkeypatch, _places(), _Db(missing_columns=True), generate=False)


# --- Outreach -----------------------------------------------------------------------------------------------


def _business(**overrides: Any) -> dict[str, Any]:
    from tests.test_outreach import business

    return business(**overrides)


def test_outreach_skips_landline_and_unverified_siret() -> None:
    from agents.outreach import select_prospects

    rows = [
        _business(id="b1", siret="11111111100011", name="Fixe", phone="+33465710000"),
        _business(id="b2", siret="22222222200011", name="Douteux", siret_status="TO_VERIFY"),
        _business(id="b3", siret="33333333300011", name="Bon", siret_status="VERIFIED"),
        _business(id="b4", siret="44444444400011", name="Ancien"),  # colonne absente : VERIFIED
        _business(id="b5", siret="55555555500011", name="Mobile 07", phone="07 12 34 56 78"),
    ]
    chosen, skipped = select_prospects(rows, set(), set(), set(), 10)
    assert [p.business_id for p in chosen] == ["b3", "b4", "b5"]
    reasons = {s["name"]: s["reason"] for s in skipped}
    assert reasons == {"Fixe": "fixe : à appeler", "Douteux": "SIRET à vérifier"}


async def test_run_outreach_reads_without_siret_status_when_column_missing(monkeypatch: pytest.MonkeyPatch,
                                                                         caplog: pytest.LogCaptureFixture) -> None:
    import agents.outreach as outreach
    from core.agents import AgentProfile
    from core.dnc import DoNotContact

    selects: list[str] = []

    class Q:
        def __init__(self, name: str) -> None:
            self.name = name

        def select(self, columns: str) -> Q:
            if self.name == "businesses":
                selects.append(columns)
                if "siret_status" in columns:
                    raise APIError({"code": "42703", "message": "column businesses.siret_status does not exist"})
            return self

        def eq(self, *_: Any) -> Q: return self
        def in_(self, *_: Any) -> Q: return self
        def order(self, *_: Any) -> Q: return self
        def range(self, *_: Any) -> Q: return self

        async def execute(self) -> Any:
            return SimpleNamespace(data=[])

    class Db:
        def table(self, name: str) -> Q: return Q(name)

    async def profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="OUTREACH", display_name="Outreach")

    async def no_dnc(*_: Any, **__: Any) -> DoNotContact:
        return DoNotContact()

    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    monkeypatch.setattr(outreach, "load_do_not_contact", no_dnc)
    with caplog.at_level("WARNING"):
        await outreach.run_outreach(db=Db(), llm=FakeLlm())  # type: ignore[arg-type]
    assert len(selects) == 2 and "siret_status" in selects[0] and "siret_status" not in selects[1]
    assert "migration 011" in caplog.text


async def test_run_outreach_propagates_other_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    import agents.outreach as outreach
    from core.agents import AgentProfile

    class Q:
        def select(self, *_: Any) -> Q: return self
        def eq(self, *_: Any) -> Q: return self
        def order(self, *_: Any) -> Q: return self
        def range(self, *_: Any) -> Q: return self

        async def execute(self) -> Any:
            raise APIError({"code": "57014", "message": "timeout"})

    class Db:
        def table(self, name: str) -> Q: return Q()

    async def profile(*_: Any) -> AgentProfile:
        return AgentProfile(name="OUTREACH", display_name="Outreach")

    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    with pytest.raises(APIError):
        await outreach.run_outreach(db=Db(), llm=FakeLlm())  # type: ignore[arg-type]


# --- Endpoint /businesses/{slug}/generate -------------------------------------------------------------------------


def _lookup(score: int | None) -> Any:
    async def lookup(slug: str) -> int | None:
        return score

    return lookup


async def test_generate_blocked_below_threshold_without_force() -> None:
    async with make_test_client(score_lookup=_lookup(55)) as (client, store):
        resp = await client.post("/businesses/atelier-lea/generate", headers=AUTH_HEADERS)
        assert resp.status_code == 409
        assert resp.json()["detail"] == "score 55/100 < 70 : confirmez pour générer quand même"
        assert store.jobs == {}  # rien n'est lancé ni réservé


async def test_generate_force_and_high_or_null_score_are_accepted() -> None:
    for score, query in [(55, "?force=true"), (70, ""), (None, ""), (100, "")]:
        async with make_test_client(score_lookup=_lookup(score)) as (client, _):
            resp = await client.post(f"/businesses/atelier-lea/generate{query}", headers=AUTH_HEADERS)
            assert resp.status_code == 202, (score, query)


async def test_generate_unreadable_score_is_503_unless_forced() -> None:
    async def broken(slug: str) -> int | None:
        raise RuntimeError("db down")

    async with make_test_client(score_lookup=broken) as (client, _):
        assert (await client.post("/businesses/atelier-lea/generate", headers=AUTH_HEADERS)).status_code == 503
        assert (await client.post("/businesses/atelier-lea/generate?force=true", headers=AUTH_HEADERS)).status_code == 202


def test_default_pagespeed_threshold_is_35() -> None:
    from core.config import Settings

    assert Settings.model_fields["pagespeed_max_score"].default == 35




async def test_slow_site_criterion_ignores_env_threshold(monkeypatch: pytest.MonkeyPatch) -> None:
    """Site à 40 avec pagespeed_max_score=50 (.env) : gardé par le filtre, mais pas « lent » (< 35) : pas de +30."""
    import agents.hunter as hunter

    async def fake_qualify(place: MapsPlace, niche: str, *_: Any) -> Any:
        raw = SimpleNamespace(name=place.title, city="Lyon", phone=place.phone, address="x", google_place_id=place.place_id,
                              legal=SimpleNamespace(siret="12345678900011"), model_dump=lambda mode="json": {})
        return raw, 40, "https://old.example.fr", "VERIFIED"

    db = _Db()
    monkeypatch.setattr(hunter, "SLOW_SITE_MAX", hunter.SLOW_SITE_MAX)
    report, _ = await _run_hunter(monkeypatch, [scored(placeId="p-40")], db, generate=False)
    # _run_hunter installe son propre _qualify (site absent -> +30) ; on réinstalle celui du site à 40.
    assert db.inserted[0]["sellability_score"] == 100
    db2 = _Db()
    import agents.copywriter  # noqa: F401
    orig = hunter._qualify
    monkeypatch.setattr(hunter, "_qualify", fake_qualify)
    monkeypatch.setattr(hunter, "get_settings", lambda: SimpleNamespace(
        apify_api_token=SimpleNamespace(get_secret_value=lambda: "t"), apify_gmaps_actor_id="a",
        hunter_max_charge_usd=1.0, pagespeed_api_key=None, pagespeed_max_score=50, brand_token="Vitro"))
    await hunter.run_hunter("boulangerie", "Lyon", 10, db=db2)  # type: ignore[arg-type]
    assert db2.inserted[0]["sellability_score"] == 70 and orig is not fake_qualify


@pytest.mark.parametrize("url", [
    "https://www.treatwell.fr/salon/x", "https://bookings.zenchef.com/r", "https://www.thefork.fr/r",
    "https://www.lafourchette.com/r", "https://www.planity.com/x", "https://www.doctolib.fr/x",
])
def test_booking_pages_are_never_a_real_website(url: str) -> None:
    from agents.hunter import has_real_website

    assert not has_real_website(url)
