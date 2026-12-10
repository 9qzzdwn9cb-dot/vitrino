import assert from "node:assert/strict";
import { test } from "node:test";
import { groupSkipped, parseSkipped } from "./hunt-skipped.ts";

test("forme invalide : liste vide", () => {
  assert.deepEqual(parseSkipped(null), []);
  assert.deepEqual(parseSkipped("x"), []);
  assert.deepEqual(parseSkipped({}), []);
  assert.deepEqual(parseSkipped({ skipped: "oui" }), []);
  assert.deepEqual(parseSkipped({ skipped: { name: "a", reason: "b" } }), []);
});

test("entrées invalides ignorées, valides conservées", () => {
  const r = parseSkipped({
    skipped: [
      { name: "Boulangerie A", reason: "déjà en base" },
      { name: 3, reason: "x" },
      { name: "B" },
      null,
      "texte",
      { name: "  ", reason: "vide" },
      { name: " C ", reason: " déjà en base ", extra: 1 },
    ],
  });
  assert.deepEqual(r, [
    { name: "Boulangerie A", reason: "déjà en base" },
    { name: "C", reason: "déjà en base" },
  ]);
});

test("regroupement par raison, plus nombreux d'abord, noms triés", () => {
  const g = groupSkipped([
    { name: "Zed", reason: "déjà en base" },
    { name: "Alpha", reason: "déjà en base" },
    { name: "Mid", reason: "site correct (mobile 47/100)" },
  ]);
  assert.deepEqual(g, [
    { reason: "déjà en base", names: ["Alpha", "Zed"] },
    { reason: "site correct (mobile 47/100)", names: ["Mid"] },
  ]);
});

test("aucune entrée : aucun groupe", () => {
  assert.deepEqual(groupSkipped([]), []);
});
