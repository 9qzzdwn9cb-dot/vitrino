import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compareErrorMessage, compareSchema, MAX_SCREENSHOT_CHARS, safeScreenshot } from "./compare.ts";

const base = {
  measuredAt: "2026-12-01T10:00:00Z",
  huntScore: 48,
  oldSite: {
    url: "http://exemple.fr",
    score: 52,
    unreachable: false,
    screenshot: "data:image/jpeg;base64,AAAA",
    lcpSeconds: 34.6,
    pageWeightKb: 8681,
    mobileViewport: true,
    https: false,
  },
  demo: { url: "https://x.vitro.test", measurable: false, score: null },
  findings: [{ side: "old", kind: "slow", text: "Lent." }],
  shareText: "Texte.",
};

test("safeScreenshot : jpeg et webp acceptés", () => {
  assert.equal(safeScreenshot("data:image/jpeg;base64,AAAA"), "data:image/jpeg;base64,AAAA");
  assert.equal(safeScreenshot("data:image/webp;base64,AA+/=="), "data:image/webp;base64,AA+/==");
});

test("safeScreenshot : type, caractères ou taille invalides -> null", () => {
  assert.equal(safeScreenshot("data:image/svg+xml;base64,AAAA"), null);
  assert.equal(safeScreenshot("data:image/png;base64,AAAA"), null);
  assert.equal(safeScreenshot("data:image/jpeg;base64,AA\"onerror=x"), null);
  assert.equal(safeScreenshot("https://evil.example/a.jpg"), null);
  assert.equal(safeScreenshot("data:image/jpeg;base64," + "A".repeat(MAX_SCREENSHOT_CHARS)), null);
  assert.equal(safeScreenshot(42), null);
});

test("compareSchema : capture invalide traitée comme null", () => {
  const r = compareSchema.parse({ ...base, oldSite: { ...base.oldSite, screenshot: "javascript:alert(1)" } });
  assert.equal(r.oldSite?.screenshot, null);
});

test("compareSchema : réponse valide, sans ancien site, et champ inconnu rejeté", () => {
  assert.equal(compareSchema.parse(base).oldSite?.screenshot, "data:image/jpeg;base64,AAAA");
  assert.equal(compareSchema.parse({ ...base, oldSite: null, huntScore: null }).oldSite, null);
  assert.equal(compareSchema.safeParse({ ...base, extra: 1 }).success, false);
  assert.equal(compareSchema.safeParse({ ...base, findings: [{ side: "x", kind: "a", text: "b" }] }).success, false);
  assert.equal(compareSchema.safeParse({ shareText: "x" }).success, false);
});

test("compareErrorMessage : 429 en minutes (arrondi au-dessus)", () => {
  assert.equal(compareErrorMessage(429, { retryAfterSeconds: 300 }), "Nouvelle mesure possible dans 5 min.");
  assert.equal(compareErrorMessage(429, { retryAfterSeconds: 61 }), "Nouvelle mesure possible dans 2 min.");
  assert.equal(compareErrorMessage(429, { retryAfterSeconds: 5 }), "Nouvelle mesure possible dans 1 min.");
  assert.match(compareErrorMessage(429, "trop vite"), /quelques minutes/);
});

test("compareErrorMessage : 503, 502, 409", () => {
  assert.match(compareErrorMessage(503, null), /clé PageSpeed/);
  assert.match(compareErrorMessage(502, null), /PageSpeed/);
  assert.match(compareErrorMessage(409, null), /Aucun site/);
});

test("Server Action : requireAdmin est appelé avant tout autre traitement", () => {
  const src = readFileSync(new URL("../app/(app)/commerces/[id]/compare-actions.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export async function measureOldSite"));
  assert.ok(body.indexOf("await requireAdmin()") !== -1);
  assert.ok(body.indexOf("await requireAdmin()") < body.indexOf("safeParse"));
  assert.ok(body.indexOf("await requireAdmin()") < body.indexOf("callApi"));
  assert.ok(src.startsWith('"use server"'));
});
