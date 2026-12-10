import assert from "node:assert/strict";
import { test } from "node:test";

import { blockedReason, initialChoice, moveChoice, parseFeatured, parseGoogleReviews, toggleChoice } from "./reviews-choice.ts";

const RAW = {
  reviews: [
    { author: "Bruno", text: "Les meilleurs croissants du quartier, vraiment.", rating: 5 },
    { author: "Chloé", text: "Trop court", rating: 5 },
    "illisible",
    { author: "Denis", text: "Attente beaucoup trop longue le dimanche matin.", rating: 2 },
    { author: "Emma", text: "Accueil chaleureux et baguette toujours croustillante.", rating: null },
  ],
};

test("parseGoogleReviews : numérotation de raw_data gardée, raisons de blocage (même règle que le backend)", () => {
  const g = parseGoogleReviews(RAW);
  assert.deepEqual(g.map((r) => [r.id, r.blocked]), [
    [0, null],
    [1, "texte trop court"],
    [3, "2 étoiles : moins de 4"],
    [4, null],
  ]);
  assert.deepEqual(parseGoogleReviews(null), []);
  assert.equal(blockedReason("A".repeat(81), "x".repeat(30), 5), "nom d'auteur trop long");
  assert.equal(blockedReason("A", "x".repeat(601), null), "texte trop long (plus de 600 caractères)");
  assert.equal(blockedReason("A", "x".repeat(600), 4), null);
  assert.equal(blockedReason("A", "🥐".repeat(600), 5), null); // 600 points de code, comme côté Python
});

test("initialChoice : retrouve les avis affichés dans l'ordre, compte ceux introuvables", () => {
  const g = parseGoogleReviews(RAW);
  const featured = parseFeatured({
    socialProof: { featuredReviews: [{ author: "Emma", text: RAW.reviews[4] && (RAW.reviews[4] as { text: string }).text }, { author: "Zoé", text: "Inventé ?" }, { bad: 1 }] },
  });
  assert.equal(featured.length, 2);
  assert.deepEqual(initialChoice(g, featured), { ids: [4], missing: 1 });
});

test("toggleChoice et moveChoice", () => {
  assert.deepEqual(toggleChoice([0], 4), [0, 4]);
  assert.deepEqual(toggleChoice([0, 4], 0), [4]);
  assert.deepEqual(toggleChoice([1, 2, 3, 4, 5, 6], 7), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(moveChoice([1, 2, 3], 2, -1), [1, 3, 2]);
  assert.deepEqual(moveChoice([1, 2, 3], 0, -1), [1, 2, 3]);
  assert.deepEqual(moveChoice([1, 2, 3], 2, 1), [1, 2, 3]);
});
