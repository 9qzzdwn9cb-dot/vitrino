"""Agent Outreach : mentions obligatoires imposées par le code, règles du corps, sélection des prospects."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agents.outreach import (
    OPT_OUT_RE,
    OutreachError,
    Prospect,
    build_prompt,
    build_system_prompt,
    check_body,
    body_budget,
    compose_message,
    draft_body,
    footer,
    select_prospects,
)
from core.agents import AgentProfile
from core.llm import LlmError, LlmResult, LlmUsage
from tests.dnc_fakes import RpcMixin, digest_row

PROFILE = AgentProfile(name="OUTREACH", display_name="Outreach")
GOOD_BODY = (
    "Bonjour Dahlia Shop ! Avec 4,8 étoiles et 104 avis Google, il ne vous manque qu'un site : "
    "nous en avons préparé un pour vous, à découvrir gratuitement pendant une semaine."
)


class FakeLlm:
    def __init__(self, *bodies: str | Exception) -> None:
        self._bodies = list(bodies)
        self.calls: list[dict[str, Any]] = []

    async def generate_json(self, **kwargs: Any) -> LlmResult:
        self.calls.append(kwargs)
        item = self._bodies.pop(0)
        if isinstance(item, Exception):
            raise item
        return LlmResult(text=json.dumps({"body": item}), usage=LlmUsage("fake", 500, 80, 0))


def business(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": "b1", "slug": "dahlia-shop", "name": "Dahlia Shop", "niche": "fleuriste", "phone": "+33612345678",
        "siret": "12345678900011", "old_website_url": None, "audit_score": None,
        "raw_data": {"city": "Lyon", "rating": 4.8, "review_count": 104},
    }
    row.update(overrides)
    return row


# --- Composition et mentions obligatoires --------------------------------------


def test_mandatory_parts_are_added_by_code() -> None:
    message = compose_message(GOOD_BODY, "https://dahlia-shop.vitro.test", "Alex", "Vitro")
    lines = message.split("\n")
    assert lines[0] == GOOD_BODY
    assert lines[1] == "https://dahlia-shop.vitro.test"
    assert lines[2].startswith("Alex, Vitro - ")  # expéditeur identifié
    assert "fiche Google" in lines[2]  # source du numéro (RGPD)
    assert "Répondez STOP" in lines[2]  # opposition simple et gratuite


@pytest.mark.parametrize(
    ("body", "problem"),
    [
        ("x" * 231, "trop long"),
        ("Bonjour 😀 voici", "caractère non autorisé"),
        ("Bonjour, voyez https://site.fr", "aucun lien"),
        ("Bonjour, voyez www.site.com", "aucun lien"),
        ("Bonjour, répondez STOP si besoin", "STOP"),
        ("Bonjour, seulement 49 € par mois", "aucun prix"),
        ("Bonjour, tu as une belle boutique", "vouvoiement"),
    ],
)
def test_body_rules(body: str, problem: str) -> None:
    assert any(problem in p for p in check_body(body, 230))


def test_good_body_passes() -> None:
    assert check_body(GOOD_BODY, 230) == []


@pytest.mark.parametrize("reply", ["STOP", "stop", " Stop. ", "STOP SMS", "STOP merci", "Stop svp", "Arrêtez",
                                   "désinscription", "Ne me contactez plus", "ne m'écrivez plus", "pas intéressé, merci"])
def test_opt_out_replies_are_recognised(reply: str) -> None:
    assert OPT_OUT_RE.search(reply)


@pytest.mark.parametrize("reply", ["Bonjour, intéressé !", "Pourquoi pas, appelez-moi", "Combien ça coûte ?"])
def test_normal_replies_are_not_opt_out(reply: str) -> None:
    assert not OPT_OUT_RE.search(reply)


def test_opt_out_applies_to_the_whole_company() -> None:
    rows = [business(id="b1", siret="11111111100011", name="Boutique 1"),
            business(id="b2", siret="11111111100029", name="Boutique 2")]
    chosen, skipped = select_prospects(rows, set(), set(), set(), limit=10, opted_out_sirens={"111111111"})
    assert chosen == [] and {s["reason"] for s in skipped} == {"a répondu STOP"}


def test_missing_siret_in_existing_tasks_does_not_crash() -> None:
    chosen, _ = select_prospects([business(siret=None)], set(), set(), set(), limit=10)
    assert chosen == []


# --- Sélection des prospects -----------------------------------------------------


def test_one_contact_per_company_and_exclusions() -> None:
    rows = [
        business(id="b1", siret="11111111100011", name="Boutique A"),
        business(id="b2", siret="11111111100029", name="Boutique A bis"),  # même SIREN
        business(id="b3", siret="22222222200011", name="Déjà brouillon"),
        business(id="b4", siret="33333333300011", name="Sans tel", phone=None),
        business(id="b5", siret=None, name="Sans SIRET"),
        business(id="b6", siret="44444444400011", name="A dit STOP"),
        business(id="b7", siret="55555555500011", name="Contacté via autre boutique"),
        business(id="b8", siret="66666666600011", name="Libre"),
    ]
    chosen, skipped = select_prospects(rows, drafted_business_ids={"b3"}, recent_contact_sirens={"555555555"},
                                       opted_out_ids={"b6"}, limit=10)
    assert [p.business_id for p in chosen] == ["b1", "b8"]
    reasons = {s["name"]: s["reason"] for s in skipped}
    assert "SIREN" in reasons["Boutique A bis"] and "autre boutique" in reasons["Contacté via autre boutique"]
    assert reasons["Sans tel"] == "pas de téléphone" and reasons["Sans SIRET"] == "pas de SIRET"
    assert reasons["A dit STOP"] == "a répondu STOP"
    assert "Déjà brouillon" not in reasons  # simplement ignoré, déjà traité


def test_limit_is_respected() -> None:
    rows = [business(id=f"b{i}", siret=f"{i:09d}00011") for i in range(1, 6)]
    chosen, _ = select_prospects(rows, set(), set(), set(), limit=2)
    assert len(chosen) == 2


# --- Prompt et rédaction ------------------------------------------------------------


def make_prospect(**overrides: Any) -> Prospect:
    data: dict[str, Any] = dict(business_id="b1", slug="dahlia-shop", name="Dahlia Shop", niche="fleuriste",
                                city="Lyon", phone="+33612345678", siren="123456789", rating=4.8, review_count=104,
                                old_website_url=None, audit_score=None)
    data.update(overrides)
    return Prospect(**data)


def test_prompt_contains_only_real_facts() -> None:
    prompt = build_prompt(make_prospect())
    assert '"note_google": 4.8' in prompt and '"site_actuel": "aucun"' in prompt
    assert "+33612345678" not in prompt  # le numéro n'est jamais envoyé au LLM
    prompt = build_prompt(make_prospect(old_website_url="http://vieux.fr", audit_score=34))
    assert "score mobile 34/100" in prompt


def test_team_instructions_come_after_core_rules() -> None:
    system = build_system_prompt(AgentProfile(name="OUTREACH", display_name="Outreach", instructions="Ton très court."))
    assert system.index("RÈGLES NON NÉGOCIABLES") < system.index("Ton très court.")


async def test_retry_once_when_body_breaks_rules() -> None:
    llm = FakeLlm("Bonjour, regardez https://x.fr pour 49 €", GOOD_BODY)
    body, usage = await draft_body(make_prospect(), llm, PROFILE)
    assert body == GOOD_BODY
    assert len(llm.calls) == 2 and "Corrige ton texte" in llm.calls[1]["prompt"]
    assert usage is not None and usage.input_tokens == 1000


async def test_fails_after_two_non_compliant_drafts_and_keeps_cost() -> None:
    with pytest.raises(OutreachError) as info:
        await draft_body(make_prospect(), FakeLlm("tu es génial " * 3, "Voir www.a.fr"), PROFILE)
    assert info.value.usage is not None and info.value.usage.input_tokens == 1000  # coût des 2 essais conservé


async def test_llm_error_is_reported() -> None:
    with pytest.raises(OutreachError, match="quota"):
        await draft_body(make_prospect(), FakeLlm(LlmError("quota")), PROFILE)


# --- Liste d'opposition durable ---------------------------------------------------


class DigestDb(RpcMixin):
    """Faux client : seule la RPC dnc_digests est utilisée par ``prepare``."""


async def test_do_not_contact_blocks_by_siren_or_phone() -> None:
    from core.dnc import build_dnc

    dnc = build_dnc([digest_row(siren="123456789", phone=None, reason="CONTACTED"),
                     digest_row(siren=None, phone="699999999", reason="OPT_OUT")])
    by_siren = business(id="b1")
    by_phone = business(id="b2", siret="98765432100011", phone="06 99 99 99 99")
    free = business(id="b3", siret="55555555500011", phone="+33611111111")
    await dnc.prepare(DigestDb(), sirets=[b["siret"] for b in (by_siren, by_phone, free)],  # type: ignore[arg-type]
                      phones=[b["phone"] for b in (by_siren, by_phone, free)])
    chosen, skipped = select_prospects([by_siren, by_phone, free], set(), set(), set(), 10, None, dnc)
    assert [p.business_id for p in chosen] == ["b3"]
    assert len(skipped) == 2 and all("opposition" in s["reason"] for s in skipped)


async def test_establishment_contacted_does_not_block_other_shop_of_same_siren() -> None:
    from core.dnc import build_dnc

    dnc = build_dnc([digest_row(siret="12345678900011", reason="CONTACTED"),
                     digest_row(place_id="PL1", reason="CONTACTED")])
    await dnc.prepare(DigestDb(), sirets=["12345678900011", "12345678900029"],  # type: ignore[arg-type]
                      place_ids=["PL1", "PL2"])
    assert dnc.blocks(siret="12345678900011")
    assert not dnc.blocks(siret="12345678900029")  # autre établissement du même SIREN
    assert dnc.blocks(place_id="PL1") and not dnc.blocks(place_id="PL2")
    assert not dnc.sirens


async def test_opt_out_siren_blocks_every_establishment() -> None:
    from core.dnc import build_dnc

    dnc = build_dnc([digest_row(siren="123456789", reason="OPT_OUT")])
    await dnc.prepare(DigestDb(), sirets=["12345678900011", "12345678900029"])  # type: ignore[arg-type]
    assert dnc.blocks(siret="12345678900011") and dnc.blocks(siret="12345678900029")


async def test_legacy_siren_only_contacted_row_still_blocks_whole_siren() -> None:
    from core.dnc import build_dnc

    dnc = build_dnc([digest_row(siren="123456789", phone=None, reason="CONTACTED")])
    await dnc.prepare(DigestDb(), sirets=["12345678900029"])  # type: ignore[arg-type]
    assert dnc.blocks(siret="12345678900029")


async def test_select_blocks_by_place_id() -> None:
    from core.dnc import build_dnc

    dnc = build_dnc([digest_row(place_id="PL1", reason="CONTACTED")])
    row = business(raw_data={"city": "Lyon", "google_place_id": "PL1"})
    await dnc.prepare(DigestDb(), sirets=[row["siret"]], phones=[row["phone"]], place_ids=["PL1"])  # type: ignore[arg-type]
    chosen, skipped = select_prospects([row], set(), set(), set(), 10, None, dnc)
    assert chosen == [] and "opposition" in skipped[0]["reason"]


def test_second_shop_same_siren_allowed_after_cooldown_refused_before() -> None:
    from datetime import UTC, datetime, timedelta

    from agents.outreach import recent_contact_sirens

    now = datetime(2026, 11, 24, 12, 0, tzinfo=UTC)

    def task(days: int, status: str = "EXECUTED") -> dict[str, Any]:
        return {"business_id": "b0", "status": status, "created_at": (now - timedelta(days=days)).isoformat(),
                "businesses": {"siret": "11111111100011"}}

    other_shop = business(id="b2", siret="11111111100029")
    old, recent = recent_contact_sirens([task(31)], now), recent_contact_sirens([task(29)], now)
    assert old == set() and recent == {"111111111"}
    assert recent_contact_sirens([task(1, "REJECTED")], now) == set()  # rejeté : ne compte pas
    chosen, _ = select_prospects([other_shop], {"b0"}, old, set(), 10)
    assert [p.business_id for p in chosen] == ["b2"]
    chosen, skipped = select_prospects([other_shop], {"b0"}, recent, set(), 10)
    assert chosen == [] and skipped[0]["reason"] == "entreprise contactée il y a moins de 30 jours (autre boutique)"


def test_only_one_shop_per_siren_in_a_batch() -> None:
    rows = [business(id="b1", siret="11111111100011"), business(id="b2", siret="11111111100029"),
            business(id="b3", siret="22222222200011")]
    chosen, skipped = select_prospects(rows, set(), set(), set(), 10)
    assert [p.business_id for p in chosen] == ["b1", "b3"] and "même SIREN" in skipped[0]["reason"]


def test_stop_in_messages_still_blocks_whole_siren_even_after_cooldown() -> None:
    rows = [business(id="b2", siret="11111111100029")]
    chosen, _ = select_prospects(rows, set(), set(), set(), 10, opted_out_sirens={"111111111"})
    assert chosen == []


async def test_load_do_not_contact_falls_back_when_columns_missing() -> None:
    from core.dnc import load_do_not_contact

    class Db(PagedDb):
        def select(self, columns: str) -> "Db":
            self.columns = columns
            return self

        async def execute(self) -> Any:
            if "siret" in self.columns:
                raise RuntimeError("{'code': '42703', 'message': 'column do_not_contact.siret does not exist'}")
            return await super().execute()

    db = Db(3)
    dnc = await load_do_not_contact(db)  # type: ignore[arg-type]
    assert len(dnc.sirens) == 3 and db.columns == "siren, phone, reason"


async def test_missing_column_error_is_not_mistaken_for_missing_table() -> None:
    from core.dnc import load_do_not_contact

    class Db(PagedDb):
        def select(self, columns: str) -> "Db":
            self.columns = columns
            return self

        async def execute(self) -> Any:
            raise RuntimeError("column do_not_contact.siret does not exist" if "siret" in self.columns else "timeout")

    with pytest.raises(RuntimeError, match="timeout"):  # repli sur anciennes colonnes, puis autre erreur : propagée
        await load_do_not_contact(Db(1))  # type: ignore[arg-type]


def test_unrelated_column_error_is_not_tolerated() -> None:
    from core.dnc import is_missing_column

    assert not is_missing_column(RuntimeError("column foo.bar does not exist"))
    assert not is_missing_column(RuntimeError("relation does not exist"))
    assert is_missing_column(RuntimeError("column do_not_contact.place_id does not exist"))
    assert is_missing_column(RuntimeError("{'code': 'PGRST204'}"))


async def test_run_outreach_paginates_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    import agents.outreach as outreach

    async def profile(*_: Any) -> Any:
        return PROFILE

    async def no_dnc(*_: Any, **__: Any) -> Any:
        from core.dnc import DoNotContact

        return DoNotContact()

    calls: list[tuple[str, tuple[Any, ...]]] = []

    class Q:
        def __init__(self, name: str) -> None:
            self.name, self.orders, self.start = name, [], 0
        def select(self, *_: Any) -> "Q": return self
        def eq(self, *_: Any) -> "Q": return self
        def in_(self, *_: Any) -> "Q": return self
        def order(self, col: str) -> "Q":
            self.orders.append(col)
            return self
        def range(self, start: int, _end: int) -> "Q":
            self.start = start
            return self
        async def execute(self) -> Any:
            calls.append((self.name, (tuple(self.orders), self.start)))
            n = 1000 if self.start == 0 and self.name == "messages" else 0
            return type("R", (), {"data": [{"business_id": None, "content": "ok"}] * n})()

    class Db:
        def table(self, name: str) -> Q: return Q(name)

    monkeypatch.setattr(outreach, "load_do_not_contact", no_dnc)
    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    await outreach.run_outreach(db=Db(), llm=FakeLlm())  # type: ignore[arg-type]
    assert [c for c in calls if c[0] == "messages"] == [("messages", (("id",), 0)), ("messages", (("id",), 1000))]
    assert ("businesses", (("updated_at", "id"), 0)) in calls and ("agent_tasks", (("id",), 0)) in calls


async def test_load_do_not_contact_tolerates_missing_table() -> None:
    from core.dnc import load_do_not_contact

    class Db:
        def table(self, name: str) -> Any:
            raise RuntimeError("relation does not exist")

    dnc = await load_do_not_contact(Db())  # type: ignore[arg-type]
    assert not dnc.blocks(siret="123456789", phone="+33612345678")


class PagedDb(RpcMixin):
    """do_not_contact avec N lignes, paginé comme PostgREST ; ``error`` simule une panne."""

    def __init__(self, total: int, error: Exception | None = None) -> None:
        self.total, self.error, self.start = total, error, 0

    def table(self, name: str) -> "PagedDb": return self
    def select(self, *_: Any) -> "PagedDb": return self
    def eq(self, *_: Any) -> "PagedDb": return self
    def order(self, *_: Any) -> "PagedDb": return self
    def range(self, start: int, end: int) -> "PagedDb":
        self.start, self.end = start, end
        return self

    async def execute(self) -> Any:
        if self.error:
            raise self.error
        rows = [digest_row(siren=f"{i:09d}", phone=None, reason="OPT_OUT") for i in range(self.total)]
        return type("R", (), {"data": rows[self.start:self.end + 1]})()


async def test_load_do_not_contact_paginates_beyond_1000() -> None:
    from core.dnc import load_do_not_contact

    db = PagedDb(2500)
    dnc = await load_do_not_contact(db)  # type: ignore[arg-type]
    await dnc.prepare(db, sirets=["000002499" + "00011"])  # type: ignore[arg-type]
    assert len(dnc.sirens) == 2500 and dnc.blocks(siret="000002499" + "00011")


async def test_load_do_not_contact_fails_closed_on_transient_error() -> None:
    from core.dnc import load_do_not_contact

    with pytest.raises(RuntimeError, match="timeout"):
        await load_do_not_contact(PagedDb(1, RuntimeError("timeout")))  # type: ignore[arg-type]
    dnc = await load_do_not_contact(PagedDb(1, RuntimeError("PGRST205 Could not find the table")))  # type: ignore[arg-type]
    assert not dnc.sirens


async def test_run_outreach_fails_when_list_unreadable(monkeypatch: pytest.MonkeyPatch) -> None:
    import agents.outreach as outreach

    async def boom(*_: Any, **__: Any) -> Any:
        raise RuntimeError("timeout")

    async def profile(*_: Any) -> Any:
        return PROFILE

    class Q:
        def __getattr__(self, _: str) -> Any: return lambda *a, **k: self
        async def execute(self) -> Any: return type("R", (), {"data": []})()

    class Db:
        def table(self, _: str) -> Q: return Q()

    monkeypatch.setattr(outreach, "load_do_not_contact", boom)
    monkeypatch.setattr(outreach, "get_agent_profile", profile)
    with pytest.raises(RuntimeError, match="timeout"):
        await outreach.run_outreach(db=Db(), llm=FakeLlm())  # type: ignore[arg-type]


# --- GSM-7 et budget ------------------------------------------------------------------


def test_footer_is_gsm7_and_without_old_wording() -> None:
    from core.sms import is_gsm7

    text = footer("Alex", "Vitro")
    assert is_gsm7(text) and "—" not in text and "être" not in text
    assert text == "Alex, Vitro - numéro trouvé sur votre fiche Google. Répondez STOP pour ne plus recevoir de message."


def test_body_budget_accounts_for_url_footer_and_newlines() -> None:
    from core.sms import septets

    url, foot = "https://a.vitro.test", footer("Alex", "Vitro")
    assert body_budget(url, foot) == 306 - septets(url) - septets(foot) - 2


def test_body_is_transliterated_before_checks() -> None:
    assert check_body("Bonjour, à l’été « Dahlia » ça œuvre…", 230) == []


def test_long_slug_message_stays_within_two_gsm7_segments() -> None:
    from core.sms import is_gsm7, sms_segments

    url = "https://" + "a" * 50 + ".vitro.test"
    budget = body_budget(url, footer("Alex", "Vitro"))
    body = "Bonjour, nous avons préparé un site pour vous, êtes-vous disponible ? " * 5
    body = body[:budget]
    assert check_body(body, budget) == []
    message = compose_message(body, url, "Alex", "Vitro")
    assert is_gsm7(message) and sms_segments(message) <= 2


async def test_draft_rejected_when_body_exceeds_budget() -> None:
    with pytest.raises(OutreachError):
        await draft_body(make_prospect(), FakeLlm("Bonjour " + "x" * 400, "Bonjour " + "y" * 390), PROFILE)
