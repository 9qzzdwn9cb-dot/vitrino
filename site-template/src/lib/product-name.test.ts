import assert from "node:assert/strict";
import { test } from "node:test";

import { displayProductName } from "./product-name.ts";

const withPrice: [string, { title: string; ref: string | null }][] = [
  ["ORCHIDEE 2 BRANCHE 400", { title: "Orchidee 2 branche", ref: "400" }],
  ["Coeur coloré 661", { title: "Coeur coloré", ref: "661" }],
  ["Bouquet 110", { title: "Bouquet", ref: "110" }],
  ["  Bouquet    110  ", { title: "Bouquet", ref: "110" }],
  // Prix, durée, taille, quantité : jamais une référence.
  ["Coupe femme 35", { title: "Coupe femme 35", ref: null }],
  ["Massage 60", { title: "Massage 60", ref: null }],
  ["Pizza 33", { title: "Pizza 33", ref: null }],
  ["Boîte de 120", { title: "Boîte de 120", ref: null }],
  ["Macarons x 24", { title: "Macarons x 24", ref: null }],
  ["Lot 100", { title: "Lot 100", ref: null }],
  ["Gâteau pour 10", { title: "Gâteau pour 10", ref: null }],
  ["Menu 12,50", { title: "Menu 12,50", ref: null }],
  ["Le Kalanchoé avec pot de céramique", { title: "Le Kalanchoé avec pot de céramique", ref: null }],
  ["Pains et baguettes de tradition", { title: "Pains et baguettes de tradition", ref: null }],
  ["Formule 2", { title: "Formule 2", ref: null }],
  ["Collection 2025", { title: "Collection 2025", ref: null }],
  ["Menu 2025", { title: "Menu 2025", ref: null }],
  ["400", { title: "400", ref: null }],
  ["SPA", { title: "SPA", ref: null }],
  ["BOULE DE PAIN", { title: "Boule de pain", ref: null }],
];

for (const [input, expected] of withPrice) {
  test(`displayProductName(${JSON.stringify(input)}) avec prix affiché`, () => {
    assert.deepEqual(displayProductName(input, { priceShown: true }), expected);
  });
}

test("sans prix affiché, le nombre final reste dans le titre (peut être le prix ou la durée)", () => {
  assert.deepEqual(displayProductName("Massage 120", { priceShown: false }), { title: "Massage 120", ref: null });
  assert.deepEqual(displayProductName("ORCHIDEE 2 BRANCHE 400", { priceShown: false }), {
    title: "Orchidee 2 branche 400",
    ref: null,
  });
});
