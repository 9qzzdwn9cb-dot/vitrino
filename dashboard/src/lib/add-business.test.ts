import assert from "node:assert/strict";
import { test } from "node:test";

import { addSchema, leadSourceLabel, parseAddResult, parseCandidates, safeHttpUrl, searchSchema } from "./add-business.ts";

const uuid = "123e4567-e89b-42d3-a456-426614174000";

test("leadSourceLabel : rien pour le Hunter", () => {
  assert.equal(leadSourceLabel("HUNTER"), null);
  assert.equal(leadSourceLabel(null), null);
  assert.equal(leadSourceLabel("MANUAL"), "Ajouté par vous");
  assert.equal(leadSourceLabel("INBOUND"), "Vous a contacté");
});

const PID = "ChIJabcdefghij123456";

test("searchSchema : nom et ville", () => {
  assert.ok(searchSchema.safeParse({ name: "Boulangerie Dupont", city: "Lyon" }).success);
  assert.ok(!searchSchema.safeParse({ name: "A", city: "Lyon" }).success);
  assert.ok(!searchSchema.safeParse({ name: "Dupont", city: "<Lyon>" }).success);
});

test("addSchema : provenance, métier et identifiant du message", () => {
  assert.ok(addSchema.safeParse({ placeId: PID, niche: "boulangerie", source: "MANUAL", contactRequestId: null }).success);
  assert.ok(addSchema.safeParse({ placeId: PID, niche: "coiffeur", source: "INBOUND", contactRequestId: uuid }).success);
  assert.ok(!addSchema.safeParse({ placeId: PID, niche: "coiffeur", source: "HUNTER", contactRequestId: null }).success);
  assert.ok(!addSchema.safeParse({ placeId: PID, niche: "coiffeur", source: "MANUAL", contactRequestId: "pas-un-uuid" }).success);
  assert.ok(!addSchema.safeParse({ placeId: "", niche: "coiffeur", source: "MANUAL", contactRequestId: null }).success);
  assert.ok(!addSchema.safeParse({ placeId: "https://maps.app.goo.gl/abc123", niche: "coiffeur", source: "MANUAL", contactRequestId: null }).success);
  // INBOUND sans message reçu : refusé (fausse source du numéro dans le SMS).
  assert.ok(!addSchema.safeParse({ placeId: PID, niche: "coiffeur", source: "INBOUND", contactRequestId: null }).success);
  assert.ok(!addSchema.safeParse({ placeId: PID, niche: "x;drop", source: "MANUAL", contactRequestId: null }).success);
});

test("parseCandidates : défensif, 5 au plus", () => {
  assert.deepEqual(parseCandidates(null), []);
  assert.deepEqual(parseCandidates({ candidates: [{ title: "sans id" }] }), []);
  const many = Array.from({ length: 8 }, (_, i) => ({ placeId: `p${i}`, title: `T${i}`, address: null }));
  const out = parseCandidates({ candidates: many });
  assert.equal(out.length, 5);
  assert.deepEqual(out[0], { placeId: "p0", title: "T0", address: null, category: null, website: null });
});

test("parseAddResult : slug, raison ou inconnu", () => {
  assert.deepEqual(parseAddResult({ slug: "dupont-lyon" }), { kind: "created", slug: "dupont-lyon", warnings: [] });
  const blocked = parseAddResult({ slug: "dupont-lyon", opposition_list: true, registry_blocked: true });
  assert.ok(blocked.kind === "created" && blocked.warnings.length === 2);
  assert.deepEqual(parseAddResult({ reason: "déjà présent" }), { kind: "refused", reason: "déjà présent" });
  assert.deepEqual(parseAddResult(null), { kind: "unknown" });
});

test("safeHttpUrl : refuse javascript:", () => {
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("https://exemple.fr/"), "https://exemple.fr/");
  assert.equal(safeHttpUrl(null), null);
});
