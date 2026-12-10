import assert from "node:assert/strict";
import { test } from "node:test";

import { groupCatalog } from "./catalog-groups.ts";

const named = (...names: string[]) => names.map((name) => ({ name }));
const names = (items: { name: string }[]) => items.map((item) => item.name);

const FLEURISTE = named(
  "Coeur coloré 661",
  "ORCHIDEE 2 BRANCHE 400",
  "Bouquet 110",
  "Boîtes à Fleurs 803",
  "Bouquet 100",
  "Bouquet 166",
  "Le Kalanchoé avec pot de céramique",
  "Rosier avec pot de céramique",
  "Deuil 620",
  "Deuil 613",
  "Coeur coloré 660",
  "Deuil 607",
);

test("catalogue réel de la fleuriste : 4 groupes dans l'ordre", () => {
  const groups = groupCatalog(FLEURISTE);
  assert.ok(groups);
  assert.deepEqual(
    groups.map((group) => group.key),
    ["bouquets", "coeurs", "plantes", "deuil"],
  );
  assert.deepEqual(names(groups[0].items), ["Bouquet 110", "Boîtes à Fleurs 803", "Bouquet 100", "Bouquet 166"]);
  assert.deepEqual(names(groups[1].items), ["Coeur coloré 661", "Coeur coloré 660"]);
  assert.deepEqual(names(groups[2].items), [
    "ORCHIDEE 2 BRANCHE 400",
    "Le Kalanchoé avec pot de céramique",
    "Rosier avec pot de céramique",
  ]);
  assert.deepEqual(names(groups[3].items), ["Deuil 620", "Deuil 613", "Deuil 607"]);
  assert.equal(groups[0].label, "Bouquets et compositions");
});

test("boulangerie : pas de regroupement", () => {
  assert.equal(groupCatalog(named("Pains et baguettes traditionnels", "Viennoiseries", "Pâtisseries et gâteaux")), null);
});

test("un seul groupe reconnu : null", () => {
  assert.equal(groupCatalog(named("Bouquet 1", "Bouquet 2", "Bouquet 3")), null);
});

test("moins de 80 % de produits reconnus : null", () => {
  const items = named("Bouquet 1", "Bouquet 2", "Coeur 1", "Coeur 2", "Cadeau", "Carte");
  assert.equal(groupCatalog(items), null);
});

test("produits non reconnus regroupés en dernier si le seuil est tenu", () => {
  const items = named("Bouquet 1", "Bouquet 2", "Coeur 1", "Coeur 2", "Plante 1", "Plante 2", "Plante 3", "Plante 4", "Plante 5", "Carte");
  const groups = groupCatalog(items);
  assert.ok(groups);
  assert.equal(groups[groups.length - 1].key, "autres");
  assert.equal(groups[groups.length - 1].label, "Autres créations");
});

test("couronne : deuil seulement avec un mot de deuil", () => {
  const items = named("Couronne de l'Avent", "Couronne mortuaire", "Deuil 1", "Bouquet 1", "Bouquet 2");
  const groups = groupCatalog(items);
  assert.ok(groups);
  const deuil = groups.find((group) => group.key === "deuil");
  assert.deepEqual(names(deuil?.items ?? []), ["Couronne mortuaire", "Deuil 1"]);
  assert.deepEqual(names(groups.find((group) => group.key === "autres")?.items ?? []), ["Couronne de l'Avent"]);
});

test("insensible aux accents et à la casse", () => {
  const groups = groupCatalog(named("CŒUR rouge", "Cœurs roses", "OBSÈQUES blanches", "Gerbe d'adieu"));
  assert.ok(groups);
  assert.deepEqual(groups.map((group) => group.key), ["coeurs", "deuil"]);
});

test("priorité : Cœur deuil va dans deuil, rosier avec pot dans plantes", () => {
  const groups = groupCatalog(named("Cœur deuil", "Deuil 2", "Rosier avec pot", "Orchidée"));
  assert.ok(groups);
  assert.deepEqual(names(groups.find((group) => group.key === "deuil")?.items ?? []), ["Cœur deuil", "Deuil 2"]);
  assert.deepEqual(names(groups.find((group) => group.key === "plantes")?.items ?? []), ["Rosier avec pot", "Orchidée"]);
});

test("liste vide : null", () => {
  assert.equal(groupCatalog([]), null);
});

test("gerbe et enterrement festifs ne vont pas en deuil", () => {
  const groups = groupCatalog(named("Gerbe de roses", "Bouquet enterrement de vie de jeune fille", "Bouquet 3", "Deuil 1", "Gerbe de deuil"));
  assert.ok(groups);
  assert.deepEqual(names(groups.find((group) => group.key === "deuil")?.items ?? []), ["Deuil 1", "Gerbe de deuil"]);
  assert.deepEqual(names(groups.find((group) => group.key === "bouquets")?.items ?? []), ["Bouquet enterrement de vie de jeune fille", "Bouquet 3"]);
  assert.deepEqual(names(groups.find((group) => group.key === "autres")?.items ?? []), ["Gerbe de roses"]);
});
