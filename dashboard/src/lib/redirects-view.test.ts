import assert from "node:assert/strict";
import { test } from "node:test";

import { readRedirects, redirectTargetLabel } from "./redirects-view.ts";

test("readRedirects : champ absent ou illisible = vide", () => {
  assert.deepEqual(readRedirects(undefined), []);
  assert.deepEqual(readRedirects(null), []);
  assert.deepEqual(readRedirects(["/a"]), []);
  assert.deepEqual(readRedirects("x"), []);
});

test("readRedirects : libellés lisibles, triés, valeurs non texte ignorées", () => {
  const rows = readRedirects({ "/nos-pains": "/#services", "/a-propos": "/", "/x": 3, "/ml": "/mentions-legales" });
  assert.deepEqual(rows.map((r) => [r.from, r.label]), [
    ["/a-propos", "Accueil"],
    ["/ml", "Mentions légales"],
    ["/nos-pains", "Catalogue"],
  ]);
});

test("redirectTargetLabel : destination inconnue renvoyée telle quelle", () => {
  assert.equal(redirectTargetLabel("/#infos"), "Infos pratiques");
  assert.equal(redirectTargetLabel("/zzz"), "/zzz");
});
