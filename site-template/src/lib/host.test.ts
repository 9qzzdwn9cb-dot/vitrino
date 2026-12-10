import assert from "node:assert/strict";
import { test } from "node:test";

import { wwwVariant } from "./host.ts";

test("wwwVariant : domaine nu -> www", () => {
  assert.equal(wwwVariant("martin.fr"), "www.martin.fr");
});

test("wwwVariant : www -> domaine nu", () => {
  assert.equal(wwwVariant("www.martin.fr"), "martin.fr");
});

test("wwwVariant : sous-domaine ordinaire ou invalide -> null", () => {
  assert.equal(wwwVariant("blog.martin.fr"), null);
  assert.equal(wwwVariant("www."), null);
  assert.equal(wwwVariant("localhost"), null);
  assert.equal(wwwVariant("www.localhost"), null);
});
