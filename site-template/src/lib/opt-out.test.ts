import assert from "node:assert/strict";
import { test } from "node:test";
import { isTooFast, optOutSlug, OPT_OUT_BOT_RE } from "./opt-out.ts";

const P = "vitro.test";
const M = "vitro.test";

test("slug déduit du Host seulement", () => {
  assert.equal(optOutSlug("boulangerie-martin.vitro.test", P, M), "boulangerie-martin");
  assert.equal(optOutSlug("Boulangerie-Martin.vitro.test:443", P, M), "boulangerie-martin");
  assert.equal(optOutSlug("boulangerie-martin.localhost:3000", P, M), "boulangerie-martin");
});

test("domaine personnalisé, racine ou Host invalide : ignoré", () => {
  assert.equal(optOutSlug("www.boulangerie-martin.fr", P, M), null);
  assert.equal(optOutSlug("vitro.test", P, M), null);
  assert.equal(optOutSlug("a b.vitro.test", P, M), null);
  assert.equal(optOutSlug(null, P, M), null);
});

test("délai minimal", () => {
  const now = 1_000_000;
  assert.equal(isTooFast(String(now - 500), now), true);
  assert.equal(isTooFast(String(now - 5_000), now), false);
  assert.equal(isTooFast("", now), false);
  assert.equal(isTooFast("abc", now), false);
  assert.equal(isTooFast(String(now - 10 * 60_000), now), false);
});

test("filtre bots", () => {
  assert.equal(OPT_OUT_BOT_RE.test("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
  assert.equal(OPT_OUT_BOT_RE.test("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari"), false);
});
