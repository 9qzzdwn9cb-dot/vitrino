import assert from "node:assert/strict";
import { test } from "node:test";
import { prospectNoticeText } from "./prospect-notice.ts";

test("texte exact avec la marque et le nom du commerce", () => {
  assert.equal(
    prospectNoticeText("TestBrand", "Boulangerie Dupont"),
    "Démonstration préparée par TestBrand pour Boulangerie Dupont, à partir de données publiques (fiche Google, SIRENE), pour vous proposer un site.",
  );
});

test("la marque n'est jamais en dur", () => {
  const text = prospectNoticeText("TestBrand", "Chez Léa");
  assert.ok(text.includes("TestBrand"));
  assert.ok(!text.includes("Vitro"));
});
