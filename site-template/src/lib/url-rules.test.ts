import assert from "node:assert/strict";
import { test } from "node:test";

import { canonicalUrl, isIndexable } from "./url-rules.ts";

const BASE = "vitro.test";
const demo = { slug: "martin", status: "ACTIVE", customDomain: null };
const branched = { slug: "martin", status: "ACTIVE", customDomain: "www.martin.fr" };

test("canonicalUrl : sans domaine client", () => {
  assert.equal(canonicalUrl(demo, BASE), "https://martin.vitro.test");
  assert.equal(canonicalUrl(demo, BASE, "martin.vitro.test"), "https://martin.vitro.test");
  assert.equal(canonicalUrl(demo, BASE, "www.martin.fr"), "https://www.martin.fr");
});

test("canonicalUrl : avec domaine client, toujours ce domaine", () => {
  assert.equal(canonicalUrl(branched, BASE), "https://www.martin.fr");
  assert.equal(canonicalUrl(branched, BASE, "martin.vitro.test"), "https://www.martin.fr");
  assert.equal(canonicalUrl(branched, BASE, "martin.fr"), "https://www.martin.fr");
});

test("isIndexable : statut", () => {
  assert.equal(isIndexable(demo, BASE, "martin.vitro.test"), true);
  assert.equal(isIndexable({ ...demo, status: "PAST_DUE" }, BASE), true);
  for (const status of ["TRIAL", "GENERATED", "READY_TO_SEND"]) assert.equal(isIndexable({ ...demo, status }, BASE), false);
});

test("isIndexable : domaine client", () => {
  assert.equal(isIndexable(branched, BASE, "www.martin.fr"), true);
  assert.equal(isIndexable(branched, BASE, "martin.vitro.test"), false);
  assert.equal(isIndexable(branched, BASE), false);
  assert.equal(isIndexable({ ...branched, status: "TRIAL" }, BASE, "www.martin.fr"), false);
});
