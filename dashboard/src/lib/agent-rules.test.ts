import assert from "node:assert/strict";
import { test } from "node:test";
import { appendRule } from "./agent-rules.ts";

test("consignes vides : une seule ligne", () => {
  assert.deepEqual(appendRule("", "Toujours vouvoyer"), { ok: true, instructions: "- Toujours vouvoyer" });
  assert.deepEqual(appendRule(null, "Toujours vouvoyer"), { ok: true, instructions: "- Toujours vouvoyer" });
});

test("ajout en fin, après un saut de ligne", () => {
  assert.deepEqual(appendRule("- A bien\n", "Pas de point d'exclamation"), {
    ok: true,
    instructions: "- A bien\n- Pas de point d'exclamation",
  });
});

test("normalisation : espaces et puce initiale", () => {
  assert.deepEqual(appendRule("", "  -   Pas   de  prix "), { ok: true, instructions: "- Pas de prix" });
  assert.deepEqual(appendRule("", "• Pas de prix"), { ok: true, instructions: "- Pas de prix" });
});

test("longueur de la règle", () => {
  assert.equal(appendRule("", "ab").ok, false);
  assert.equal(appendRule("", "x".repeat(301)).ok, false);
  assert.equal(appendRule("", "x".repeat(300)).ok, true);
});

test("doublon insensible à la casse, aux accents et aux espaces", () => {
  const res = appendRule("Texte\n- Éviter  les clichés", "eviter les cliches");
  assert.deepEqual(res, { ok: false, reason: "Règle déjà présente." });
});

test("dépassement du maximum", () => {
  const res = appendRule("a".repeat(95), "Une règle", 100);
  assert.equal(res.ok, false);
  assert.equal(appendRule("a".repeat(80), "Une règle", 100).ok, true);
});
