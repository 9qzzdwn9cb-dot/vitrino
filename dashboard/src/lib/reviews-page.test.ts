import assert from "node:assert/strict";
import { test } from "node:test";

import { buildReviewsParams, isGoogleReviewUrl, reviewsParamsSchema, reviewsPublicUrl } from "./reviews-page.ts";

test("lien Google : valides et refusés", () => {
  assert.equal(isGoogleReviewUrl("https://search.google.com/local/writereview?placeid=ChIJ_a-1"), true);
  assert.equal(isGoogleReviewUrl("https://g.page/r/Ab-c/review"), true);
  assert.equal(isGoogleReviewUrl("https://g.page/r/Ab-c/"), true);
  for (const u of [
    "http://g.page/r/abc",
    "https://g.page/r/abc?x=1",
    "https://search.google.com/local/writereview?placeid=a&b=c",
    "https://search.google.com/local/writereview",
    "https://search.google.com.evil.fr/local/writereview?placeid=a",
    "https://search.google.com:8443/local/writereview?placeid=a",
    "https://search.google.com/local/writereview?placeid=a#x",
    "https://u@g.page/r/abc",
    "https://g.page/r/a b",
  ]) {
    assert.equal(isGoogleReviewUrl(u), false, u);
  }
});

test("réglages : schéma strict et longueurs", () => {
  assert.equal(reviewsParamsSchema.safeParse({ title: "Votre avis compte", intro: null, googleReviewUrl: "https://g.page/r/abc" }).success, true);
  assert.equal(reviewsParamsSchema.safeParse({ title: "x".repeat(61) }).success, false);
  assert.equal(reviewsParamsSchema.safeParse({ intro: "x".repeat(301) }).success, false);
  assert.equal(reviewsParamsSchema.safeParse({ intro: "" }).success, false);
  assert.equal(reviewsParamsSchema.safeParse({ extra: 1 }).success, false);
  assert.equal(reviewsParamsSchema.safeParse({ googleReviewUrl: "https://evil.fr" }).success, false);
});

test("buildReviewsParams : intro vide efface, champs vides omis", () => {
  assert.deepEqual(buildReviewsParams({ title: " ", intro: "", googleReviewUrl: "" }), { intro: null });
  assert.deepEqual(buildReviewsParams({ title: "T", intro: " Merci ", googleReviewUrl: " https://g.page/r/a " }), {
    title: "T",
    intro: "Merci",
    googleReviewUrl: "https://g.page/r/a",
  });
});

test("URL publique de /avis", () => {
  assert.equal(reviewsPublicUrl("WWW.Martin.fr", "https://martin.vitro.test"), "https://www.martin.fr/avis");
  assert.equal(reviewsPublicUrl(null, "https://martin.vitro.test/"), "https://martin.vitro.test/avis");
});
