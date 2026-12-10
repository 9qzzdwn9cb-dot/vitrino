"""Liste d'opposition hachée (migration 020) : prepare + blocks, échec fermé, lots, écritures en clair."""

from __future__ import annotations

import re
from typing import Any

import pytest

from core.dnc import DncError, DncNotPrepared, DncRpcMissing, build_dnc
from scripts import purge_prospects as pp
from tests.dnc_fakes import RpcMixin, digest_row, fake_digest
from tests.test_purge import NOW, Db, Q


class FakeDb(RpcMixin):
    pass


def make_dnc() -> Any:
    return build_dnc([
        digest_row(siren="123456789", reason="OPT_OUT"),
        digest_row(siret="98765432100011", reason="CONTACTED"),
        digest_row(phone="612345678", reason="CONTACTED"),
        digest_row(place_id="PLACE1", reason="CONTACTED"),
    ])


async def test_prepare_then_blocks_siren_from_siret() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, sirets=["12345678900011", "55555555500011"])
    assert dnc.blocks(siret="12345678900011")  # SIREN bloqué dérivé du SIRET
    assert not dnc.blocks(siret="55555555500011")


async def test_prepare_then_blocks_exact_siret_only() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, sirets=["98765432100011", "98765432100029"])
    assert dnc.blocks(siret="98765432100011") and not dnc.blocks(siret="98765432100029")


@pytest.mark.parametrize("phone", ["+33612345678", "06 12 34 56 78", "0612345678", "+33 6 12 34 56 78", "06.12.34.56.78"])
async def test_phone_formats_share_the_same_key(phone: str) -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, phones=[phone])
    assert dnc.blocks(phone=phone)


async def test_place_id_and_unrelated_values() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, place_ids=["PLACE1", "PLACE2"], phones=["+33699999999"])
    assert dnc.blocks(place_id="PLACE1") and not dnc.blocks(place_id="PLACE2")
    assert not dnc.blocks(phone="+33699999999")


async def test_digests_are_typed_siren_and_phone_do_not_collide() -> None:
    dnc = build_dnc([digest_row(phone="123456789", reason="CONTACTED")])  # même chaîne qu'un SIREN
    await dnc.prepare(FakeDb(), sirets=["12345678900011"])  # type: ignore[arg-type]
    assert not dnc.blocks(siret="12345678900011")


def test_blocks_unprepared_key_raises() -> None:
    dnc = make_dnc()
    for kwargs in ({"siret": "12345678900011"}, {"phone": "0612345678"}, {"place_id": "PLACE1"}):
        with pytest.raises(DncNotPrepared):
            dnc.blocks(**kwargs)
    assert not dnc.blocks()  # aucune clé : rien à préparer


async def test_partially_prepared_raises_even_if_other_key_matches() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, place_ids=["PLACE1"])
    with pytest.raises(DncNotPrepared):
        dnc.blocks(place_id="PLACE1", phone="0612345678")


async def test_prepare_caches_and_only_asks_missing() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, phones=["0612345678"])
    await dnc.prepare(db, phones=["0612345678", "0712345678"])
    asked = [v for _, p in db.rpc_calls for v in p["p_values"]]
    assert asked == ["612345678", "712345678"]


async def test_prepare_batches_of_5000() -> None:
    dnc, db = make_dnc(), FakeDb()
    phones = [f"+3367{i:07d}" for i in range(12001)]
    await dnc.prepare(db, phones=phones)
    sizes = [len(p["p_values"]) for _, p in db.rpc_calls]
    assert sizes == [5000, 5000, 2001] and all(n == "dnc_digests" for n, _ in db.rpc_calls)
    assert dnc.blocks(phone=phones[-1]) is False


async def test_prepare_sends_only_normalized_valid_values() -> None:
    dnc, db = make_dnc(), FakeDb()
    await dnc.prepare(db, sirets=["12345678900011", "123", None, ""], phones=["12", None, "0612345678"],
                      place_ids=["x" * 301, "", None, "OK"])
    pairs = {(k, v) for _, p in db.rpc_calls for k, v in zip(p["p_kinds"], p["p_values"], strict=True)}
    assert pairs == {("siren", "123456789"), ("siret", "12345678900011"), ("phone", "612345678"), ("place_id", "OK")}
    assert not dnc.blocks(place_id="x" * 301)  # trop long : jamais écrit dans la liste, jamais comparé


async def test_rpc_error_propagates_fail_closed() -> None:
    dnc, db = make_dnc(), FakeDb()
    db.rpc_error = RuntimeError("timeout")
    with pytest.raises(RuntimeError, match="timeout"):
        await dnc.prepare(db, phones=["0612345678"])
    with pytest.raises(RuntimeError, match="timeout"):
        await dnc.check(db, phone="0612345678")


async def test_missing_rpc_gives_clear_error() -> None:
    dnc, db = make_dnc(), FakeDb()
    db.rpc_error = RuntimeError("{'code': 'PGRST202', 'message': 'Could not find the function public.dnc_digests'}")
    with pytest.raises(DncRpcMissing, match="020"):
        await dnc.prepare(db, phones=["0612345678"])


async def test_incomplete_rpc_answer_is_an_error() -> None:
    class Short(FakeDb):
        def rpc(self, name: str, params: dict[str, Any]) -> Any:
            call = super().rpc(name, params)

            async def execute() -> Any:
                return type("R", (), {"data": []})()
            call.execute = execute  # type: ignore[method-assign]
            return call

    with pytest.raises(DncError):
        await make_dnc().prepare(Short(), phones=["0612345678"])


async def test_check_is_prepare_plus_blocks() -> None:
    dnc, db = make_dnc(), FakeDb()
    assert await dnc.check(db, siret="12345678900011", phone="0699999999")
    assert not await dnc.check(db, phone="0699999999", place_id="PLACE9")


async def test_empty_list_blocks_nothing_without_rpc() -> None:
    dnc, db = build_dnc([]), FakeDb()
    assert not await dnc.check(db, siret="12345678900011", phone="0612345678", place_id="P")
    assert db.rpc_calls == []


def test_fake_digest_shape() -> None:
    assert re.fullmatch(r"[0-9a-f]{64}", fake_digest("siren", "123456789"))


# --- Purge : écritures toujours en clair, normalisées -------------------------------


async def test_purge_inserts_only_normalized_plain_values() -> None:
    db = Db()
    db.businesses[0]["place_id"] = "PLACE1"
    await pp.purge(db, NOW, apply=True)  # type: ignore[arg-type]
    values = [v for row in db.dnc for k, v in row.items() if k != "reason"]
    assert values and not any(re.fullmatch(r"[0-9a-f]{64}", v) for v in values)
    assert all(
        (k == "siren" and re.fullmatch(r"\d{9}", v)) or (k == "siret" and re.fullmatch(r"\d{14}", v))
        or (k == "phone" and re.fullmatch(r"\d{9}", v)) or (k == "place_id" and 1 <= len(v) <= 300)
        for row in db.dnc for k, v in row.items() if k != "reason")


async def test_load_existing_dnc_reads_digests_and_unreadable_list_stops_purge() -> None:
    db = Db()
    assert await pp.load_existing_dnc(db) == set()  # type: ignore[arg-type]  # lisible : garde-fou passé

    class Broken(Q):
        async def execute(self) -> Any:
            if self.name == "do_not_contact" and self.op == "select":
                raise RuntimeError("timeout")
            return await super().execute()

    class BrokenDb(Db):
        def table(self, name: str) -> Q: return Broken(self, name)

    bdb = BrokenDb()
    with pytest.raises(RuntimeError, match="timeout"):
        await pp.purge(bdb, NOW, apply=True)  # type: ignore[arg-type]
    assert bdb.deleted == [] and bdb.dnc == []


async def test_record_dnc_does_not_reinsert_values_already_written_in_this_run_and_tolerates_unique_index() -> None:
    db = Db()
    row = {"dnc_reason": "OPT_OUT", "siret": "11122233300011", "phone": "+33611111111", "place_id": ""}
    existing: set[tuple[str, str, str]] = set()
    await pp.record_dnc(db, row, existing)  # type: ignore[arg-type]
    await pp.record_dnc(db, row, existing)  # type: ignore[arg-type]
    assert db.dnc == [{"siren": "111222333", "reason": "OPT_OUT"}, {"phone": "611111111", "reason": "OPT_OUT"}]

    class Dup(Q):
        async def execute(self) -> Any:
            if self.op == "insert":
                raise RuntimeError("duplicate key value violates unique constraint 23505")
            return await super().execute()

    class DupDb(Db):
        def table(self, name: str) -> Q: return Dup(self, name)

    await pp.record_dnc(DupDb(), row, set())  # type: ignore[arg-type]  # index unique = filet, pas d'erreur
