"""Ajout d'un commerce choisi par le fondateur (MANUAL / INBOUND) : pipeline Hunter pour un seul lieu."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from postgrest.exceptions import APIError

import agents.hunter as hunter
from agents.copywriter import CopywriterInputError, check_required_facts
from agents.hunter import (
    MIGRATION_034_HINT,
    CompanyMatch,
    ManualAddSetupError,
    add_business,
)
from agents.outreach import select_prospects
from core.agents import AgentProfile
from core.dnc import load_do_not_contact
from integrations import pagespeed
from schemas.raw_business import RawBusiness
from tests.dnc_fakes import RpcMixin, digest_row
from tests.test_hunter import company, etab, make_place
from tests.test_hunter_v2 import MOBILE

PLACE_ID = "ChIJabcdefghij123456"
CONTACT_ID = "11111111-2222-3333-4444-555555555555"


class _Q:
    def __init__(self, db: _Db, table: str) -> None:
        self.db, self.table_name, self.row, self.columns = db, table, None, ""

    def select(self, columns: str = "*", *_: Any) -> _Q:
        self.columns = columns
        return self

    def eq(self, *_: Any) -> _Q: return self
    def order(self, *_: Any) -> _Q: return self
    def range(self, *_: Any) -> _Q: return self
    def limit(self, *_: Any) -> _Q: return self

    def insert(self, row: Any) -> _Q:
        self.row = row
        return self

    async def execute(self) -> Any:
        if self.row is not None:
            if self.table_name == "businesses":
                self.db.inserted.append(self.row)
                return SimpleNamespace(data=[{"id": "biz-1"}])
            if self.table_name == "agent_tasks":
                self.db.tasks.append(self.row)
            if self.table_name == "do_not_contact":
                if self.db.dnc_write_fails:
                    raise APIError({"code": "500", "message": "boom"})
                self.db.dnc_written.append(self.row)
            return SimpleNamespace(data=[])
        if self.table_name == "businesses":
            if self.db.missing_034 and "lead_source" in self.columns:
                raise APIError({"code": "42703", "message": "column businesses.lead_source does not exist"})
            return SimpleNamespace(data=self.db.existing)
        if self.table_name == "do_not_contact":
            return SimpleNamespace(data=self.db.dnc_rows)
        if self.table_name == "contact_requests":
            return SimpleNamespace(data=[{"id": CONTACT_ID}] if self.db.contact_exists else [])
        return SimpleNamespace(data=[])


class _Db(RpcMixin):
    def __init__(self, existing: list[dict[str, Any]] | None = None, dnc_rows: list[dict[str, Any]] | None = None,
                 missing_034: bool = False, contact_exists: bool = True) -> None:
        self.contact_exists = contact_exists
        self.dnc_written: list[dict[str, Any]] = []
        self.dnc_write_fails = False
        self.existing = existing or []
        self.dnc_rows = dnc_rows or []
        self.missing_034 = missing_034
        self.inserted: list[dict[str, Any]] = []
        self.tasks: list[dict[str, Any]] = []

    def table(self, name: str) -> _Q: return _Q(self, name)


class _Env:
    """Remplace Apify, le registre et PageSpeed ; compte les appels payants."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, place: Any, match: CompanyMatch | str | None,
                 *, pagespeed_key: str | None = None, score: int = 20) -> None:
        self.apify_calls = 0
        self.place = place
        self.match = match
        settings = SimpleNamespace(
            apify_api_token=SimpleNamespace(get_secret_value=lambda: "t"), apify_gmaps_actor_id="a",
            hunter_max_charge_usd=1.0, brand_token="Vitro",
            pagespeed_api_key=SimpleNamespace(get_secret_value=lambda: pagespeed_key) if pagespeed_key else None)

        async def fake_fetch(**kwargs: Any) -> Any:
            self.apify_calls += 1
            assert kwargs["place_ids"] == [PLACE_ID] and kwargs["max_reviews"] == 30 and kwargs["max_images"] == 12
            return SimpleNamespace(places=[self.place] if self.place else [], cost_usd=0.03)

        async def fake_find(place: Any, niche: str, http: Any) -> Any:
            if self.match == "API_DOWN":
                raise hunter.recherche_entreprises.EntreprisesApiError("down")
            return (self.match, "test") if self.match is not None else (None, "SIRET introuvable avec certitude")

        async def fake_score(http: Any, url: str, key: str) -> int:
            return score

        async def fake_profile(*_: Any) -> AgentProfile:
            return AgentProfile(name="HUNTER", display_name="Hunter")

        monkeypatch.setattr(hunter, "get_settings", lambda: settings)
        monkeypatch.setattr(hunter, "fetch_place_photos", fake_fetch)
        monkeypatch.setattr(hunter, "_find_company", fake_find)
        monkeypatch.setattr(hunter.pagespeed, "mobile_score", fake_score)
        monkeypatch.setattr(hunter, "get_agent_profile", fake_profile)


def _place(**overrides: Any) -> Any:
    base: dict[str, Any] = {"placeId": PLACE_ID, "phoneUnformatted": MOBILE}
    return make_place(**{**base, **overrides})


def _match(**extra: Any) -> CompanyMatch:
    return CompanyMatch(company("111111111", "BOULANGERIE DU MARCHE", [etab("21 RUE DES LILAS 69009 LYON")], **extra),
                        etab("21 RUE DES LILAS 69009 LYON"), "STREET")


async def test_manual_add_creates_scraped_row_like_the_hunter(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    db = _Db()
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert report.created and report.slug
    row = db.inserted[0]
    assert row["status"] == "SCRAPED" and row["lead_source"] == "MANUAL" and row["contact_request_id"] is None
    assert row["siret"] == "12312312700003" and row["siret_status"] == "VERIFIED"
    assert row["old_website_url"] is None and row["sellability_score"] == 80  # sans site +30, mobile, avis, note
    assert RawBusiness.model_validate(row["raw_data"]).google_place_id == PLACE_ID
    assert report.as_payload()["slug"] == report.slug and "reason" not in report.as_payload()
    task = db.tasks[0]
    assert (task["agent_name"], task["action_type"], task["status"], task["business_id"]) == (
        "HUNTER", "ADD_BUSINESS", "EXECUTED", "biz-1")
    assert report.apify_cost_usd == 0.03


async def test_task_payload_holds_only_codes_and_numbers(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    db = _Db()
    await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    payload = db.tasks[0]["payload"]

    def scalars(value: Any) -> list[Any]:
        return [x for v in value.values() for x in (scalars(v) if isinstance(v, dict) else [v])]

    for item in scalars(payload):
        assert item is None or isinstance(item, (bool, int, float)) or item in {"MANUAL", "CREATED", "VERIFIED"}
    assert "Pain excellent" not in str(db.tasks[0]) and "avis" not in str(db.tasks[0]).lower()


async def test_good_old_site_is_kept_with_its_score_not_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(website="https://www.mon-site.fr"), _match(), pagespeed_key="k", score=92)
    db = _Db()
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert report.created
    assert db.inserted[0]["old_website_url"] == "https://www.mon-site.fr" and db.inserted[0]["audit_score"] == 92
    assert db.inserted[0]["sellability_score"] == 50  # site correct : pas de +30 (mobile 25 + avis 15 + note 10)


async def test_old_site_without_pagespeed_key_is_kept_unmeasured(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(website="https://www.mon-site.fr"), _match())
    db = _Db()
    assert (await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)).created  # type: ignore[arg-type]
    assert db.inserted[0]["old_website_url"] == "https://www.mon-site.fr" and db.inserted[0]["audit_score"] is None


async def test_pagespeed_failure_does_not_refuse(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(website="https://www.mon-site.fr"), _match(), pagespeed_key="k")

    async def boom(*_: Any) -> int:
        raise pagespeed.PageSpeedError("x")

    monkeypatch.setattr(hunter.pagespeed, "mobile_score", boom)
    db = _Db()
    assert (await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)).created  # type: ignore[arg-type]


@pytest.mark.parametrize("match", [None, "API_DOWN"])
async def test_unknown_siret_creates_a_to_verify_row_without_siret(monkeypatch: pytest.MonkeyPatch,
                                                                    match: Any) -> None:
    _Env(monkeypatch, _place(), match)
    db = _Db()
    # API de registre en panne : refus pour MANUAL (opposition inconnue), fiche « à vérifier » pour INBOUND.
    if match == "API_DOWN":
        refused = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
        assert not refused.created and "registre" in refused.as_payload()["reason"] and not db.inserted
    report = await add_business(PLACE_ID, "boulangerie", "INBOUND" if match else "MANUAL",
                                CONTACT_ID if match else None, db=db)  # type: ignore[arg-type]
    assert report.created
    row = db.inserted[-1]
    assert row["siret"] is None and row["siret_status"] == "TO_VERIFY"
    raw = RawBusiness.model_validate(row["raw_data"])
    assert raw.legal.siret is None and raw.legal.company_name and raw.legal.head_office_address


async def test_gps_only_match_keeps_siret_to_verify(monkeypatch: pytest.MonkeyPatch) -> None:
    gps = CompanyMatch(_match().company, _match().establishment, "GPS")
    _Env(monkeypatch, _place(), gps)
    db = _Db()
    await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert db.inserted[0]["siret_status"] == "TO_VERIFY" and db.inserted[0]["siret"] == "12312312700003"


async def test_already_known_by_place_id_refuses_before_any_paid_call(monkeypatch: pytest.MonkeyPatch) -> None:
    env = _Env(monkeypatch, _place(), _match())
    db = _Db(existing=[{"id": "1", "slug": "deja-la", "phone": "+33600000009", "place_id": PLACE_ID}])
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert not report.created and env.apify_calls == 0 and not db.inserted
    payload = report.as_payload()
    assert payload["existing_slug"] == "deja-la" and payload["reason"] == "déjà en base" and "slug" not in payload
    assert db.tasks[0]["payload"]["refusal_code"] == "ALREADY_KNOWN"


async def test_already_known_by_phone_returns_existing_slug(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    db = _Db(existing=[{"id": "1", "slug": "meme-tel", "phone": MOBILE, "place_id": "ChIJautre0000000000"}])
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert report.as_payload()["existing_slug"] == "meme-tel" and not db.inserted


@pytest.mark.parametrize("overrides,reason", [
    ({"permanentlyClosed": True}, "fermé"),
    ({"countryCode": "BE"}, "hors France ou sans code postal"),
    ({"postalCode": None}, "hors France ou sans code postal"),
    ({"phoneUnformatted": None}, "pas de téléphone (contact obligatoire)"),
])
async def test_hunter_filters_still_refuse(monkeypatch: pytest.MonkeyPatch, overrides: dict[str, Any],
                                           reason: str) -> None:
    _Env(monkeypatch, _place(**overrides), _match())
    db = _Db()
    report = await add_business(PLACE_ID, "boulangerie", "INBOUND", CONTACT_ID, db=db)  # type: ignore[arg-type]
    assert not report.created and report.as_payload()["reason"] == reason and not db.inserted


async def test_place_missing_from_apify_result_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, None, _match())
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=_Db())  # type: ignore[arg-type]
    assert report.as_payload()["reason"] == "fiche Google introuvable"


# --- Liste d'opposition et registre -----------------------------------------------------------------------


async def test_manual_refused_when_place_is_on_do_not_contact_before_apify(monkeypatch: pytest.MonkeyPatch) -> None:
    env = _Env(monkeypatch, _place(), _match())
    db = _Db(dnc_rows=[digest_row(siren=None, siret=None, place_id=PLACE_ID, phone=None, reason="CONTACTED")])
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert not report.created and env.apify_calls == 0
    assert report.as_payload()["reason"] == "liste d'opposition (STOP ou déjà contacté)"


async def test_manual_refused_when_siren_opted_out(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    db = _Db(dnc_rows=[digest_row(siren="123123127", siret=None, place_id=None, phone=None, reason="OPT_OUT")])
    report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
    assert not report.created and not db.inserted


async def test_manual_refused_by_registry_opposition_or_non_diffusible(monkeypatch: pytest.MonkeyPatch) -> None:
    for extra in ({"opposition_diffusion_commerciale": True}, {"statut_diffusion": "P"}):
        _Env(monkeypatch, _place(), _match(**extra))
        db = _Db()
        report = await add_business(PLACE_ID, "boulangerie", "MANUAL", db=db)  # type: ignore[arg-type]
        assert not report.created and "registre" in report.as_payload()["reason"] and not db.inserted


async def test_inbound_with_do_not_contact_is_created_but_outreach_still_blocks_it(
        monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    db = _Db(dnc_rows=[digest_row(siren="123123127", siret=None, place_id=None, phone=None, reason="OPT_OUT")])
    report = await add_business(PLACE_ID, "boulangerie", "INBOUND", CONTACT_ID, db=db)  # type: ignore[arg-type]
    assert report.created and report.opposition_list
    row = db.inserted[0]
    assert row["lead_source"] == "INBOUND" and row["contact_request_id"] == CONTACT_ID
    assert row["siret"] == "12312312700003"  # gardé : le SIREN reste bloqué par la liste d'opposition

    # Passage par Outreach (fiche prête à envoyer) : aucun brouillon de SMS.
    dnc = await load_do_not_contact(db)  # type: ignore[arg-type]
    business = {"id": "biz-1", "slug": report.slug, "name": "X", "niche": "boulangerie", "phone": row["phone"],
                "siret": row["siret"], "raw_data": row["raw_data"], "siret_status": row["siret_status"],
                "lead_source": "INBOUND"}
    await dnc.prepare(db, sirets=[row["siret"]], phones=[row["phone"]], place_ids=[PLACE_ID])  # type: ignore[arg-type]
    chosen, skipped = select_prospects([business], set(), set(), set(), 5, dnc=dnc)
    assert not chosen and skipped[0]["reason"] == "liste d'opposition (déjà contacté ou STOP)"


async def test_inbound_registry_opposition_creates_unusable_to_verify_row(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match(opposition_diffusion_commerciale=True))
    db = _Db()
    report = await add_business(PLACE_ID, "boulangerie", "INBOUND", CONTACT_ID, db=db)  # type: ignore[arg-type]
    assert report.created and report.registry_blocked
    row = db.inserted[0]
    assert row["siret"] is None and row["siret_status"] == "TO_VERIFY"
    assert db.tasks[0]["payload"]["registry_blocked"] is True
    # Décision du 10/12/2026 : opposition inscrite durablement (SIREN + fiche Google), jamais le SIRET en clair ailleurs.
    assert db.dnc_written == [{"siren": "111111111", "reason": "OPT_OUT"}, {"place_id": PLACE_ID, "reason": "OPT_OUT"}]
    business = {"id": "b", "slug": "x", "name": "X", "niche": "boulangerie", "phone": row["phone"], "siret": None,
                "raw_data": row["raw_data"], "siret_status": "TO_VERIFY"}
    chosen, skipped = select_prospects([business], set(), set(), set(), 5)
    assert not chosen and skipped[0]["reason"] == "pas de SIRET"


def test_outreach_refuses_to_verify_siret_even_with_14_digits() -> None:
    business = {"id": "b", "slug": "x", "name": "X", "niche": "boulangerie", "phone": MOBILE,
                "siret": "12312312700003", "raw_data": {"city": "Lyon"}, "siret_status": "TO_VERIFY"}
    chosen, skipped = select_prospects([business], set(), set(), set(), 5)
    assert not chosen and skipped[0]["reason"] == "SIRET à vérifier"


# --- Migration, paramètres, copywriter ---------------------------------------------------------------------


async def test_missing_migration_034_fails_clearly_before_apify(monkeypatch: pytest.MonkeyPatch) -> None:
    env = _Env(monkeypatch, _place(), _match())
    with pytest.raises(ManualAddSetupError, match="migration 034") as excinfo:
        await add_business(PLACE_ID, "boulangerie", "MANUAL", db=_Db(missing_034=True))  # type: ignore[arg-type]
    assert str(excinfo.value) == MIGRATION_034_HINT and env.apify_calls == 0
    assert isinstance(excinfo.value, LookupError)  # erreur de réglage : le coupe-circuit ne la compte pas


async def test_contact_request_only_for_inbound(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match())
    with pytest.raises(ValueError):
        await add_business(PLACE_ID, "boulangerie", "MANUAL", CONTACT_ID, db=_Db())  # type: ignore[arg-type]


def test_copywriter_refuses_to_generate_without_siret() -> None:
    from tests.test_copywriter import make_raw

    raw = make_raw()
    ok = raw.model_copy(update={"legal": raw.legal.model_copy(update={"siret": None})})
    with pytest.raises(CopywriterInputError, match="SIRET"):
        check_required_facts(ok)
    check_required_facts(raw)


# --- Provenance INBOUND : un vrai message reçu est exigé ----------------------------------------------------


async def test_inbound_without_contact_request_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    env = _Env(monkeypatch, _place(), _match())
    with pytest.raises(ValueError):
        await add_business(PLACE_ID, "boulangerie", "INBOUND", db=_Db())  # type: ignore[arg-type]
    assert env.apify_calls == 0


async def test_inbound_with_unknown_contact_request_refused_before_apify(monkeypatch: pytest.MonkeyPatch) -> None:
    env = _Env(monkeypatch, _place(), _match())
    db = _Db(contact_exists=False)
    report = await add_business(PLACE_ID, "boulangerie", "INBOUND", CONTACT_ID, db=db)  # type: ignore[arg-type]
    assert not report.created and env.apify_calls == 0 and not db.inserted
    assert report.as_payload()["reason"] == "message de contact introuvable"
    assert db.tasks[0]["payload"]["refusal_code"] == "CONTACT_NOT_FOUND"


async def test_inbound_registry_opposition_not_created_if_opt_out_write_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    _Env(monkeypatch, _place(), _match(opposition_diffusion_commerciale=True))
    db = _Db()
    db.dnc_write_fails = True
    with pytest.raises(APIError):
        await add_business(PLACE_ID, "boulangerie", "INBOUND", CONTACT_ID, db=db)  # type: ignore[arg-type]
    assert not db.inserted


async def test_record_opt_out_ignores_duplicates() -> None:
    from core.dnc import record_opt_out

    class _Dup(_Db):
        def table(self, name: str) -> _Q:
            q = _Q(self, name)

            async def dup() -> Any:
                raise APIError({"code": "23505", "message": "duplicate key"})
            q.execute = dup  # type: ignore[method-assign]
            return q

    assert await record_opt_out(_Dup(), siren="123123127", place_id=PLACE_ID) == 2  # type: ignore[arg-type]
    assert await record_opt_out(_Dup(), siren=None, place_id=None) == 0  # type: ignore[arg-type]
