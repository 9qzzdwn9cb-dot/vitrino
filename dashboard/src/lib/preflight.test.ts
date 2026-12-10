import assert from "node:assert/strict";
import { test } from "node:test";
import { isSiteMediaUrl, preflightAlerts, sortForReview } from "./preflight.ts";

const MEDIA = "https://abc.supabase.co/storage/v1/object/public/site-media/boulangerie/hero.webp";
const good = {
  hero: { heroImage: MEDIA },
  servicesOrMenu: [{ name: "Pain", price: "1,20 €" }],
  socialProof: { featuredReviews: [{ author: "A", text: "Top" }] },
};

test("site complet : aucune alerte", () => {
  assert.deepEqual(preflightAlerts(good), []);
});

test("config absente ou illisible", () => {
  assert.deepEqual(preflightAlerts(null), ["Site introuvable"]);
  assert.deepEqual(preflightAlerts("x"), ["Site introuvable"]);
  assert.deepEqual(preflightAlerts({}), ["Site introuvable"]);
});

test("héros hors site-media ou absent", () => {
  assert.deepEqual(preflightAlerts({ ...good, hero: { heroImage: "https://images.unsplash.com/a.jpg" } }), ["Héros sans vraie photo"]);
  assert.deepEqual(preflightAlerts({ ...good, hero: {} }), ["Héros sans vraie photo"]);
  assert.equal(isSiteMediaUrl("https://x.co/storage/v1/object/public/site-media/"), false);
  assert.equal(isSiteMediaUrl("http://x.co/storage/v1/object/public/site-media/a.webp"), false);
});

test("tarifs et avis", () => {
  const noPrice = { ...good, servicesOrMenu: [{ name: "A", price: " " }, { name: "B", price: null }, { name: "C" }] };
  assert.deepEqual(preflightAlerts(noPrice), ["Aucun tarif affiché"]);
  assert.deepEqual(preflightAlerts({ ...good, socialProof: { featuredReviews: [] } }), ["Aucun avis cité"]);
  assert.deepEqual(preflightAlerts({ ...good, socialProof: undefined }), ["Aucun avis cité"]);
});

test("tri : non bloqués, score décroissant, NULL en dernier, stable", () => {
  const items = [
    { id: "a", score: 50, blocked: false },
    { id: "b", score: null, blocked: false },
    { id: "c", score: 99, blocked: true },
    { id: "d", score: 80, blocked: false },
    { id: "e", score: 50, blocked: false },
    { id: "f", score: null, blocked: true },
  ];
  assert.deepEqual(sortForReview(items).map((i) => i.id), ["d", "a", "e", "b", "c", "f"]);
  assert.deepEqual(items.map((i) => i.id), ["a", "b", "c", "d", "e", "f"]);
});
