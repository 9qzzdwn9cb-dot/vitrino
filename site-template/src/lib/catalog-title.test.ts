import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogNavLabel, catalogTitle, DEFAULT_CATALOG_TITLE } from "./catalog-title.ts";

test("titre du catalogue par métier", () => {
  assert.equal(catalogTitle("Boulangerie pâtisserie"), "Nos pains et pâtisseries");
  assert.equal(catalogTitle("fleuriste"), "Nos créations");
  assert.equal(catalogTitle("Restaurant"), "La carte");
  assert.equal(catalogTitle("salon de thé"), "La carte");
  assert.equal(catalogTitle("Ostéopathe"), "Nos soins");
  assert.equal(catalogTitle("plombier chauffagiste"), "Nos services");
  assert.equal(catalogTitle("coiffeur"), "Nos prestations");
  assert.equal(catalogTitle("barbier"), "Nos prestations");
});

test("métier absent ou inconnu : titre par défaut", () => {
  assert.equal(catalogTitle(null), DEFAULT_CATALOG_TITLE);
  assert.equal(catalogTitle("librairie"), DEFAULT_CATALOG_TITLE);
});

test("libellé du menu aligné sur le titre", () => {
  assert.equal(catalogNavLabel("fleuriste"), "Créations");
  assert.equal(catalogNavLabel("boulangerie"), "Produits");
  assert.equal(catalogNavLabel("pizzeria"), "La carte");
  assert.equal(catalogNavLabel("coiffeur"), "Prestations");
  assert.equal(catalogNavLabel(null), "Prestations");
});
