import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canAdopt,
  costLabel,
  estimateLabel,
  isSandboxAgent,
  requestRequired,
  sameInstructions,
  sandboxErrorMessage,
  sandboxResponseSchema,
  smsSegments,
} from "./sandbox.ts";

const errors = { current: null, candidate: null };
const outreach = { angle: "a", message: "Bonjour\nSTOP", body: "Bonjour", warnings: [], length: 120 };
const copy = {
  headline: "h",
  subheadline: "s",
  cta_text: "Appeler",
  services: [{ name: "Coupe", price: null, description: null }],
  faq: [{ question: "q", answer: "r" }],
  cliches: ["sur mesure"],
  attempts: 1,
};
const concierge = { summary: "ok", changes: ["Horaires : 8h → 9h"], unsupported: [] };

test("réponses valides pour chaque agent", () => {
  assert.ok(sandboxResponseSchema.safeParse({ agent: "OUTREACH", current: outreach, candidate: outreach, errors, cost_usd: 0.008 }).success);
  assert.ok(sandboxResponseSchema.safeParse({ agent: "COPYWRITER", current: copy, candidate: copy, errors, cost_usd: 0.06 }).success);
  assert.ok(sandboxResponseSchema.safeParse({ agent: "CONCIERGE", current: concierge, candidate: concierge, errors, cost_usd: 0.01 }).success);
});

test("réponses invalides refusées", () => {
  assert.ok(!sandboxResponseSchema.safeParse({ agent: "HUNTER", current: null, candidate: null, errors, cost_usd: 0 }).success);
  assert.ok(!sandboxResponseSchema.safeParse({ agent: "OUTREACH", current: copy, candidate: null, errors, cost_usd: 0 }).success);
  assert.ok(!sandboxResponseSchema.safeParse({ agent: "OUTREACH", current: null, candidate: null, cost_usd: 0 }).success);
  assert.ok(!sandboxResponseSchema.safeParse({ agent: "CONCIERGE", current: concierge, candidate: null, errors, cost_usd: -1 }).success);
});

test("colonne nulle avec erreur", () => {
  const r = sandboxResponseSchema.safeParse({
    agent: "CONCIERGE",
    current: null,
    candidate: concierge,
    errors: { current: "Échec", candidate: null },
    cost_usd: 0.005,
  });
  assert.ok(r.success);
  assert.equal(r.data.current, null);
  assert.equal(r.data.errors.current, "Échec");
});

test("segments SMS GSM-7", () => {
  assert.equal(smsSegments(160), 1);
  assert.equal(smsSegments(161), 2);
  assert.equal(smsSegments(306), 2);
  assert.equal(smsSegments(307), 3);
});

test("agents du bac à sable : HUNTER exclu", () => {
  assert.ok(isSandboxAgent("OUTREACH") && isSandboxAgent("COPYWRITER") && isSandboxAgent("CONCIERGE"));
  assert.ok(!isSandboxAgent("HUNTER"));
  assert.ok(!isSandboxAgent(undefined));
});

test("demande obligatoire pour le Concierge seulement", () => {
  assert.equal(requestRequired("CONCIERGE"), true);
  assert.equal(requestRequired("OUTREACH"), false);
  assert.equal(requestRequired("COPYWRITER"), false);
});

test("sameInstructions normalise retours chariot et espaces", () => {
  assert.ok(sameInstructions("a\r\nb ", "\na\nb"));
  assert.ok(!sameInstructions("a", "b"));
});

test("canAdopt", () => {
  assert.equal(canAdopt({ testedInstructions: null, candidateOk: false, currentText: "x" }), false);
  assert.equal(canAdopt({ testedInstructions: "x", candidateOk: false, currentText: "x" }), false);
  assert.equal(canAdopt({ testedInstructions: "x", candidateOk: true, currentText: "x\r\n" }), true);
  assert.equal(canAdopt({ testedInstructions: "x", candidateOk: true, currentText: "y" }), false);
});

test("libellés de coût et d'estimation", () => {
  assert.equal(costLabel(0.008), "0,8 ct");
  assert.equal(costLabel(0), "0 ct");
  assert.equal(estimateLabel("CONCIERGE"), "≈ 1,2 ct");
  assert.equal(estimateLabel("COPYWRITER"), "≈ 8 ct");
});

test("budget testé avant le code 429", () => {
  assert.equal(sandboxErrorMessage(429, "Budget mensuel atteint."), "Budget mensuel atteint.");
  assert.equal(sandboxErrorMessage(429, "Trop vite"), "Patientez quelques secondes.");
  assert.equal(sandboxErrorMessage(504, ""), "Délai dépassé, réessayez.");
});
