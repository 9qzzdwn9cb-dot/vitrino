import assert from "node:assert/strict";
import { test } from "node:test";

import { schemaOrgType } from "./schema-type.ts";

const CASES: Array<[string, string]> = [
  ["boulangerie", "Bakery"], ["Pâtissier", "Bakery"],
  ["fleuriste", "Florist"],
  ["coiffeur", "HairSalon"], ["Coiffure mixte", "HairSalon"], ["barbier", "HairSalon"], ["barber", "HairSalon"],
  ["Institut de beauté", "BeautySalon"], ["esthétique", "BeautySalon"], ["onglerie", "BeautySalon"],
  ["restaurant", "Restaurant"], ["Crêperie", "Restaurant"], ["traiteur", "Restaurant"],
  ["café", "CafeOrCoffeeShop"], ["Salon de thé", "CafeOrCoffeeShop"],
  ["bar", "BarOrPub"], ["Bar à vins", "BarOrPub"],
  ["ostéopathe", "MedicalBusiness"], ["kiné", "MedicalBusiness"], ["podologue", "MedicalBusiness"],
  ["plombier", "Plumber"], ["chauffagiste", "Plumber"],
  ["électricien", "Electrician"], ["peintre", "HousePainter"], ["serrurier", "Locksmith"], ["couvreur", "RoofingContractor"],
  ["maçon", "HomeAndConstructionBusiness"], ["Menuisier", "HomeAndConstructionBusiness"], ["artisan", "HomeAndConstructionBusiness"],
];

test("schemaOrgType : chaque famille, accents et casse", () => {
  for (const [niche, expected] of CASES) assert.equal(schemaOrgType(niche), expected, niche);
});

test("schemaOrgType : salon de thé vs salon de coiffure", () => {
  assert.equal(schemaOrgType("salon de thé"), "CafeOrCoffeeShop");
  assert.equal(schemaOrgType("salon de coiffure"), "HairSalon");
});

test("schemaOrgType : barbier n'est pas un bar", () => {
  assert.equal(schemaOrgType("barbier"), "HairSalon");
  assert.equal(schemaOrgType("bar"), "BarOrPub");
});

test("schemaOrgType : inconnu ou null -> LocalBusiness", () => {
  assert.equal(schemaOrgType("dentiste"), "LocalBusiness");
  assert.equal(schemaOrgType(""), "LocalBusiness");
  assert.equal(schemaOrgType(null), "LocalBusiness");
});
