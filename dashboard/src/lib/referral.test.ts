import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReferralMessage,
  isReferralEligible,
  isReferralTodayDue,
  referralActionLabel,
  referralActions,
  referralAvailableOn,
  type ReferralInput,
} from "./referral.ts";

const SINCE = "2026-10-01T10:00:00Z"; // jour de Paris : 2026-10-01
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const input = (over: Partial<ReferralInput> = {}): ReferralInput => ({
  status: "ACTIVE", sinceIso: SINCE, optedOut: false, dncUnreadable: false, sent: false, now: at("2026-10-31"), ...over,
});

test("J+29 non éligible, J+30 éligible", () => {
  assert.equal(isReferralEligible(input({ now: at("2026-10-30") })), false);
  assert.equal(isReferralEligible(input({ now: at("2026-10-31") })), true);
});

test("Aujourd'hui : J+60 inclus, J+61 disparaît (mais reste éligible pour la fiche)", () => {
  assert.equal(isReferralTodayDue(input({ now: at("2026-11-30") })), true);
  assert.equal(isReferralTodayDue(input({ now: at("2026-12-01") })), false);
  assert.equal(isReferralEligible(input({ now: at("2026-12-01") })), true);
});

test("PAST_DUE et autres statuts exclus", () => {
  for (const status of ["PAST_DUE", "TRIAL", "CHURNED", "DISCARDED"]) assert.equal(isReferralEligible(input({ status })), false);
});

test("opposition, liste illisible, déjà envoyée, date inconnue : exclus", () => {
  assert.equal(isReferralEligible(input({ optedOut: true })), false);
  assert.equal(isReferralEligible(input({ dncUnreadable: true })), false);
  assert.equal(isReferralEligible(input({ sent: true })), false);
  assert.equal(isReferralEligible(input({ sinceIso: null })), false);
  assert.equal(isReferralEligible(input({ sinceIso: "pas une date" })), false);
});

test("22h30 UTC le 1er octobre = 2 octobre à Paris (heure d'été)", () => {
  assert.equal(referralAvailableOn("2026-10-01T22:30:00Z"), "2026-11-01");
  assert.equal(referralAvailableOn(null), null);
});

test("message : 19 visites sans chiffres, 20 visites avec chiffres", () => {
  const low = buildReferralMessage({ days: 31, visits: 19, calls: 5, brandName: "Vitro" });
  assert.ok(!low.includes("visite") && !low.includes("cliqué"));
  const ok = buildReferralMessage({ days: 31, visits: 20, calls: 5, brandName: "Vitro" });
  assert.ok(ok.includes("Ces 30 derniers jours, il a reçu 20 visites et 5 personnes ont cliqué pour vous appeler."));
});

test("message : 0 appel omis, 1 appel au singulier, lecture en erreur sans chiffres", () => {
  assert.ok(buildReferralMessage({ days: 31, visits: 412, calls: 0, brandName: "Vitro" }).includes("il a reçu 412 visites."));
  assert.ok(buildReferralMessage({ days: 31, visits: 412, calls: 1, brandName: "Vitro" }).includes("et 1 personne a cliqué pour vous appeler."));
  const failed = buildReferralMessage({ days: 31, visits: null, calls: null, brandName: "Vitro" });
  assert.ok(!/\d/.test(failed));
});

test("message : « depuis un mois » jusqu'à J+59, « depuis plus d'un mois » dès J+60", () => {
  assert.ok(buildReferralMessage({ days: 59, visits: 0, calls: 0, brandName: "Vitro" }).includes("en ligne depuis un mois,"));
  assert.ok(buildReferralMessage({ days: 60, visits: 0, calls: 0, brandName: "Vitro" }).includes("en ligne depuis plus d'un mois,"));
});

test("message : ni prix, ni lien, signature BRAND_NAME", () => {
  const text = buildReferralMessage({ days: 40, visits: 412, calls: 23, brandName: "Atelier Test" });
  assert.ok(!text.includes("€") && !text.includes("http") && !text.includes("www"));
  assert.ok(text.endsWith("transmettre mon numéro. — Atelier Test"));
});

test("libellé Aujourd'hui : singulier et pluriel", () => {
  assert.equal(referralActionLabel(1), "Demande de parrainage à envoyer (1)");
  assert.equal(referralActionLabel(3), "Demandes de parrainage à envoyer (3)");
  assert.deepEqual(referralActions([], new Date()), []);
  const [a] = referralActions([{ id: "b", name: "Zed" }, { id: "a", name: "Alpha" }], new Date());
  assert.equal(a.kind, "REFERRAL");
  assert.equal(a.businessName, "Demandes de parrainage à envoyer (2)");
  assert.equal(a.href, "/commerces/a");
});
