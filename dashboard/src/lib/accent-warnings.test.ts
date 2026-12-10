import assert from "node:assert/strict";
import { test } from "node:test";
import { readAccentWarnings } from "./accent-warnings.ts";

test("valeur absente ou invalide : liste vide", () => {
  assert.deepEqual(readAccentWarnings(undefined), []);
  assert.deepEqual(readAccentWarnings(null), []);
  assert.deepEqual(readAccentWarnings("pret → prêt"), []);
  assert.deepEqual(readAccentWarnings({ 0: "a" }), []);
});

test("garde uniquement les chaînes non vides", () => {
  assert.deepEqual(readAccentWarnings(["pret → prêt", 3, null, "", "  "]), ["pret → prêt"]);
});

test("10 entrées maximum et 80 caractères maximum", () => {
  const many = Array.from({ length: 15 }, (_, i) => `m${i}`);
  assert.equal(readAccentWarnings(many).length, 10);
  assert.equal(readAccentWarnings(["x".repeat(200)])[0].length, 80);
});
