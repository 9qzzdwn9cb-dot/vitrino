import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCostUsd, formatNextRun, formatRunNow, newTargetSchema, parseAutopilot, settingsSchema, targetPatchSchema } from "./autopilot.ts";

const ok = { enabled: true, runHour: 9, dailyCapUsd: 2, outreachLimit: 5 };

test("settingsSchema : bornes", () => {
  assert.ok(settingsSchema.safeParse(ok).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, runHour: 5 }).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, runHour: 18 }).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, dailyCapUsd: 0.04 }).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, dailyCapUsd: 5.01 }).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, dailyCapUsd: 1.234 }).success);
  assert.ok(settingsSchema.safeParse({ ...ok, dailyCapUsd: 0.05, outreachLimit: 0 }).success);
  assert.ok(!settingsSchema.safeParse({ ...ok, outreachLimit: 21 }).success);
});

test("newTargetSchema : motif et longueurs", () => {
  const t = { niche: "boulangerie", city: "Saint-Étienne", maxPlaces: 5, generate: false };
  assert.ok(newTargetSchema.safeParse(t).success);
  assert.ok(newTargetSchema.safeParse({ ...t, niche: "coiffeur d'art", city: "L’Isle-Adam" }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, niche: "a" }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, niche: "x".repeat(41) }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, city: "y".repeat(61) }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, niche: "-pain" }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, city: "Lyon_69" }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, city: "Lyon<script>" }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, maxPlaces: 0 }).success);
  assert.ok(!newTargetSchema.safeParse({ ...t, maxPlaces: 21 }).success);
});

test("targetPatchSchema : uuid et champ requis", () => {
  const id = "3f0c1d0e-5b7a-4c1e-9a52-0d6f8b1c2e34";
  assert.ok(targetPatchSchema.safeParse({ id, enabled: false }).success);
  assert.ok(!targetPatchSchema.safeParse({ id: "abc", enabled: false }).success);
  assert.ok(!targetPatchSchema.safeParse({ id }).success);
  assert.ok(!targetPatchSchema.safeParse({ id, maxPlaces: 25 }).success);
});

test("formatNextRun", () => {
  const now = new Date("2026-12-08T11:00:00Z");
  assert.equal(formatNextRun("2026-12-09T06:00:00Z", true, now), "mercredi 9 décembre à 7 h");
  assert.equal(formatNextRun("2026-12-09T06:30:00Z", true, now), "mercredi 9 décembre à 7 h 30");
  assert.equal(formatNextRun("2026-12-08T06:00:00Z", true, now), "aujourd'hui, dès que possible (vérifié toutes les 5 minutes)");
  assert.equal(formatNextRun("2026-12-09T06:00:00Z", false), "Désactivé");
  assert.equal(formatNextRun(null, true), "Non planifié");
  assert.equal(formatNextRun("pas une date", true), null);
});

test("formatCostUsd et formatRunNow", () => {
  assert.equal(formatCostUsd(0.042), "0,042 $");
  assert.equal(formatCostUsd(0.35), "0,35 $");
  assert.equal(formatCostUsd(0), "0,00 $");
  assert.equal(formatRunNow({ huntLaunched: true, huntPlaces: 5, outreachLaunched: false, outreachRequested: 0 }), "Chasse lancée (5 lieux) ; aucun brouillon lancé.");
});

test("parseAutopilot refuse une forme inattendue", () => {
  assert.equal(parseAutopilot(null), null);
  assert.equal(parseAutopilot({ settings: {}, targets: [], runs: [] }), null);
  const good = { settings: { ...ok, lastRunOn: null }, targets: [], nextRunAt: null, runs: [] };
  assert.equal(parseAutopilot(good)?.settings.runHour, 9);
});
