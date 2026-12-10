import assert from "node:assert/strict";
import { test } from "node:test";

import { previewSrc } from "./preview-url.ts";

const BASE = "https://demo.example.fr/?apercu=1";

test("ajoute la révision avec & quand la base a déjà une requête", () => {
  assert.equal(previewSrc(BASE, "abc1"), "https://demo.example.fr/?apercu=1&r=abc1");
});

test("ajoute la révision avec ? quand la base n'a pas de requête", () => {
  assert.equal(previewSrc("https://demo.example.fr/", 3), "https://demo.example.fr/?r=3");
});

test("sans révision ni rechargement, la base est inchangée", () => {
  assert.equal(previewSrc(BASE, null), BASE);
  assert.equal(previewSrc(BASE, undefined), BASE);
  assert.equal(previewSrc(BASE, ""), BASE);
  assert.equal(previewSrc(BASE, "", 0), BASE);
});

test("le rechargement ajoute n, avec ou sans révision", () => {
  assert.equal(previewSrc(BASE, "abc1", 2), "https://demo.example.fr/?apercu=1&r=abc1&n=2");
  assert.equal(previewSrc(BASE, null, 1), "https://demo.example.fr/?apercu=1&n=1");
});

test("la révision est encodée et le fragment reste à la fin", () => {
  assert.equal(previewSrc("https://x.fr/?apercu=1#top", "a b", 1), "https://x.fr/?apercu=1&r=a%20b&n=1#top");
});
