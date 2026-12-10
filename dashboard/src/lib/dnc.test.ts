import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { dncKeys, prepareDncDigests, phoneKey, type DncRpc } from "./dnc.ts";
import { optOutMatcher } from "./radar.ts";

const fake = (kind: string, value: string) => createHash("sha256").update(`${kind}:${value}`).digest("hex");
const VALID: Record<string, RegExp> = { siren: /^[0-9]{9}$/, siret: /^[0-9]{14}$/, phone: /^[0-9]{9}$/ };

/** RPC factice : refuse tout le lot sur une valeur invalide, comme la vraie, et trace les appels. */
function fakeRpc() {
  const calls: { kinds: string[]; values: string[] }[] = [];
  const rpc: DncRpc = async ({ p_kinds, p_values }) => {
    calls.push({ kinds: p_kinds, values: p_values });
    if (p_kinds.length > 5000) return { data: null, error: { message: "lot trop grand" } };
    for (let i = 0; i < p_kinds.length; i++) {
      const re = VALID[p_kinds[i]];
      if (re ? !re.test(p_values[i]) : p_values[i].length < 1 || p_values[i].length > 300) return { data: null, error: { message: "invalid dnc value" } };
    }
    return { data: p_kinds.map((k, i) => ({ kind: k, value: p_values[i], digest: fake(k, p_values[i]) })), error: null };
  };
  return { rpc, calls };
}
const none = { phone: null, siret: null, placeId: null };

test("clé de candidat non préparée : bloqué (échec fermé)", () => {
  const empty = { siren: new Map(), siret: new Map(), phone: new Map(), place_id: new Map() };
  const m = optOutMatcher([], empty);
  assert.equal(m({ ...none, phone: "0612345678" }), true);
  assert.equal(m({ ...none, siret: "12345678900027" }), true);
  assert.equal(m({ ...none, placeId: "ChIJabc" }), true);
  assert.equal(m(none), false); // aucune clé : rien à bloquer
});

test("SIREN dérivé du siret : autre établissement du même SIREN bloqué", async () => {
  const { rpc } = fakeRpc();
  const cand = { ...none, siret: "12345678900027" };
  const table = await prepareDncDigests(rpc, [cand, { ...none, siret: "99999999900011" }]);
  const m = optOutMatcher([{ siren: fake("siren", "123456789") }], table);
  assert.equal(m(cand), true);
  assert.equal(m({ ...none, siret: "99999999900011" }), false);
});

test("téléphone : formats multiples, même clé de 9 chiffres", async () => {
  const { rpc } = fakeRpc();
  const formats = ["0612345678", "+33 6 12 34 56 78", "06.12.34.56.78", "+33612345678", "0033612345678"];
  for (const f of formats) assert.equal(phoneKey(f), "612345678");
  const table = await prepareDncDigests(rpc, formats.map((f) => ({ ...none, phone: f })));
  assert.equal(table.phone.size, 1);
  const m = optOutMatcher([{ phone: fake("phone", "612345678") }], table);
  for (const f of formats) assert.equal(m({ ...none, phone: f }), true);
});

test("découpage en lots de 5000 maximum, valeurs dédupliquées", async () => {
  const { rpc, calls } = fakeRpc();
  const cands = Array.from({ length: 12 }, (_, i) => ({ ...none, placeId: `p${i}` }));
  const table = await prepareDncDigests(rpc, [...cands, ...cands], 5);
  assert.deepEqual(calls.map((c) => c.values.length), [5, 5, 2]);
  assert.equal(table.place_id.size, 12);
  const big = Array.from({ length: 12_001 }, (_, i) => ({ ...none, placeId: `q${i}` }));
  const r = fakeRpc();
  await prepareDncDigests(r.rpc, big);
  assert.deepEqual(r.calls.map((c) => c.values.length), [5000, 5000, 2001]);
  const huge = fakeRpc();
  await prepareDncDigests(huge.rpc, big, 999_999); // un lot demandé trop grand est ramené à 5000
  assert.ok(huge.calls.every((c) => c.values.length <= 5000));
});

test("n'envoie jamais de valeur invalide à la RPC", async () => {
  const { rpc, calls } = fakeRpc();
  await prepareDncDigests(rpc, [
    { phone: "12345", siret: "1234", placeId: "" },
    { phone: "abc", siret: "1234567890002X", placeId: "x".repeat(301) },
    { phone: "0612345678", siret: "12345678900027", placeId: "ok" },
  ]);
  for (const c of calls) {
    c.kinds.forEach((k, i) => {
      const v = c.values[i];
      if (k === "place_id") assert.ok(v.length >= 1 && v.length <= 300);
      else assert.match(v, VALID[k]);
    });
  }
  assert.deepEqual(dncKeys({ phone: "12345", siret: "1234", placeId: "" }), { siren: null, siret: null, phone: null, place_id: null });
  assert.equal(calls.flatMap((c) => c.values).length, 4); // phone, siret, siren, place_id valides du 3e commerce
});

test("RPC en erreur ou réponse inattendue : lève (l'appelant échoue fermé)", async () => {
  await assert.rejects(prepareDncDigests(async () => ({ data: null, error: { message: "function does not exist" } }), [{ ...none, phone: "0612345678" }]));
  await assert.rejects(prepareDncDigests(async () => ({ data: [{ kind: "phone", value: "612345678", digest: "clair" }], error: null }), [{ ...none, phone: "0612345678" }]));
});

test("dncKeys : même normalisation que le backend (espaces dans le SIRET)", async () => {
  const { dncKeys } = await import("./dnc.ts");
  assert.deepEqual(dncKeys({ phone: null, siret: "123 456 789 00011", placeId: null }), {
    siren: "123456789",
    siret: "12345678900011",
    phone: null,
    place_id: null,
  });
  assert.equal(dncKeys({ phone: null, siret: "123456789", placeId: null }).siren, "123456789");
  assert.equal(dncKeys({ phone: null, siret: "123456789", placeId: null }).siret, null);
});
