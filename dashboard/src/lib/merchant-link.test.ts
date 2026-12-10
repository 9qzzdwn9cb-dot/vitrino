import assert from "node:assert/strict";
import { test } from "node:test";

import { canHaveMerchantLink, isSafeLinkUrl, merchantLinkLabel, parseMerchantLinkState } from "./merchant-link.ts";

test("statuts éligibles : TRIAL, ACTIVE, PAST_DUE seulement", () => {
  for (const s of ["TRIAL", "ACTIVE", "PAST_DUE"]) assert.equal(canHaveMerchantLink(s), true);
  for (const s of ["SCRAPED", "GENERATED", "READY_TO_SEND", "CHURNED", "DISCARDED", ""]) assert.equal(canHaveMerchantLink(s), false);
});

test("parseMerchantLinkState : lecture de la réponse du backend", () => {
  assert.deepEqual(parseMerchantLinkState({ active: false, createdAt: null, expiresAt: null, lastUsedAt: null }), { active: false });
  assert.deepEqual(parseMerchantLinkState({ active: true, createdAt: "2026-12-01T10:00:00Z", expiresAt: "2027-03-01T10:00:00Z", lastUsedAt: null }), {
    active: true,
    createdAt: "2026-12-01T10:00:00Z",
    expiresAt: "2027-03-01T10:00:00Z",
    lastUsedAt: null,
  });
  assert.equal(parseMerchantLinkState(null), null);
  assert.equal(parseMerchantLinkState("oui"), null);
  assert.equal(parseMerchantLinkState({}), null);
  assert.equal(parseMerchantLinkState({ active: "true" }), null);
});

test("merchantLinkLabel : aucun lien, jamais utilisé, dernière utilisation (jour de Paris)", () => {
  assert.equal(merchantLinkLabel({ active: false }), "Aucun lien");
  assert.equal(
    merchantLinkLabel({ active: true, createdAt: null, expiresAt: "2027-03-01T10:00:00Z", lastUsedAt: null }),
    "Lien actif jusqu'au 01/03/2027 · jamais utilisé",
  );
  assert.equal(
    merchantLinkLabel({ active: true, createdAt: null, expiresAt: "2027-03-01T10:00:00Z", lastUsedAt: "2026-12-08T23:30:00Z" }),
    "Lien actif jusqu'au 01/03/2027 · dernière utilisation le 09/12/2026",
  );
  assert.equal(merchantLinkLabel({ active: true, createdAt: null, expiresAt: "illisible", lastUsedAt: null }), "Lien actif · jamais utilisé");
});

test("isSafeLinkUrl : /gerer?token= en http(s) seulement", () => {
  assert.equal(isSafeLinkUrl(`https://boulangerie.vitro.test/gerer?token=${"a".repeat(43)}`), true);
  assert.equal(isSafeLinkUrl(`http://boulangerie.localhost:3000/gerer?token=${"a".repeat(43)}`), true);
  assert.equal(isSafeLinkUrl("https://x.fr/gerer"), false);
  assert.equal(isSafeLinkUrl("https://x.fr/autre?token=abc"), false);
  assert.equal(isSafeLinkUrl("javascript:alert(1)"), false);
  assert.equal(isSafeLinkUrl("pas une url"), false);
  assert.equal(isSafeLinkUrl(42), false);
});
