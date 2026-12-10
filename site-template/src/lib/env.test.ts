import assert from "node:assert/strict";
import { test } from "node:test";

import { configIssues, normalizeSiret } from "./env.ts";
import { healthPayload } from "./health.ts";

const FULL = {
  PREVIEW_BASE_DOMAIN: "vitro.test",
  BRAND_NAME: "Vitro",
  REVALIDATE_SECRET: "s".repeat(32),
  HOSTING_NAME: "Hébergeur",
  HOSTING_ADDRESS: "1 rue X, Paris",
  HOSTING_PHONE: "+33 1 00 00 00 00",
  BRAND_LEGAL_NAME: "Jean Dupont EI",
  BRAND_SIRET: "123 456 789 01234",
  BRAND_CONTACT: "contact@vitro.test",
  BRAND_ADDRESS: "1 rue de l'Exemple, 59000 Lille",
  BRAND_PHONE: "+33612345678",
};

test("configIssues : tout défini", () => {
  assert.deepEqual(configIssues(FULL), []);
});

test("configIssues : ROOT_DOMAIN accepté à la place de PREVIEW_BASE_DOMAIN", () => {
  assert.deepEqual(configIssues({ ...FULL, PREVIEW_BASE_DOMAIN: undefined, ROOT_DOMAIN: "x.fr" }), []);
});

test("configIssues : rien défini", () => {
  const issues = configIssues({});
  assert.equal(issues.length, 11);
  for (const name of ["PREVIEW_BASE_DOMAIN", "BRAND_NAME", "REVALIDATE_SECRET", "HOSTING_NAME", "HOSTING_ADDRESS", "HOSTING_PHONE", "BRAND_LEGAL_NAME", "BRAND_SIRET", "BRAND_CONTACT", "BRAND_ADDRESS", "BRAND_PHONE"]) {
    assert.ok(issues.some((i) => i.includes(name)), name);
  }
});

test("configIssues : SIRET invalide", () => {
  const issues = configIssues({ ...FULL, BRAND_SIRET: "1234" });
  assert.equal(issues.length, 1);
  assert.match(issues[0], /BRAND_SIRET.*invalide/);
  assert.equal(normalizeSiret("123 456 789 01234"), "12345678901234");
  assert.equal(normalizeSiret("1234567890123A"), undefined);
});

test("healthPayload : détail seulement avec le bon secret", () => {
  const raw = { ...FULL, BRAND_NAME: undefined };
  assert.deepEqual(healthPayload(raw, null), { ok: true, config: "incomplete" });
  assert.deepEqual(healthPayload(raw, "Bearer faux"), { ok: true, config: "incomplete" });
  const ok = healthPayload(raw, `Bearer ${FULL.REVALIDATE_SECRET}`);
  assert.equal(ok.issues?.length, 1);
  assert.deepEqual(healthPayload(FULL, null), { ok: true, config: "complete" });
  assert.deepEqual(healthPayload({}, "Bearer "), { ok: true, config: "incomplete" });
});

test("configIssues : téléphone de l'hébergeur et URL non https signalés", () => {
  const issues = configIssues({ HOSTING_URL: "http://exemple.fr" });
  assert.ok(issues.some((i) => i.startsWith("HOSTING_PHONE")));
  assert.ok(issues.some((i) => i.includes("https://")));
  assert.ok(!configIssues({ HOSTING_URL: "https://exemple.fr" }).some((i) => i.startsWith("HOSTING_URL")));
});
