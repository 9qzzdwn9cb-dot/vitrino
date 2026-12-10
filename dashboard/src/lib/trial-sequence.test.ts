import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSequence, currentStep, trialDay, type SequenceInput } from "./trial-sequence.ts";

const base: SequenceInput = {
  brandName: "Vitro",
  businessName: "Chez Test",
  contactName: null,
  siteUrl: "https://chez-test.vitro.test",
  city: "Lyon",
  oldSiteMobileScore: null,
  report: "Bonjour, depuis la mise en ligne de votre site le 20 novembre : 41 visites.",
  trialStartIso: "2026-11-20T10:00:00Z",
  trialEndIso: "2026-11-27T10:00:00Z",
  now: new Date("2026-11-20T12:00:00Z"),
  sentSteps: [],
};
const step = (input: SequenceInput, s: string) => buildSequence(input).find((x) => x.step === s)!;

test("jours de Paris : même jour = 0, passage de minuit Paris (hiver)", () => {
  assert.equal(trialDay("2026-11-20T10:00:00Z", new Date("2026-11-20T22:30:00Z")), 0); // 23 h 30 Paris
  assert.equal(trialDay("2026-11-20T10:00:00Z", new Date("2026-11-20T23:30:00Z")), 1); // 0 h 30 Paris le 21
});

test("jours de Paris : heure d'été (UTC+2) et changement d'heure", () => {
  assert.equal(trialDay("2026-07-10T10:00:00Z", new Date("2026-07-10T21:59:00Z")), 0);
  assert.equal(trialDay("2026-07-10T10:00:00Z", new Date("2026-07-10T22:01:00Z")), 1);
  // Passage à l'heure d'hiver (25 octobre 2026) : 7 jours calendaires
  assert.equal(trialDay("2026-10-22T10:00:00Z", new Date("2026-10-29T10:00:00Z")), 7);
  // Début à 23 h 59 Paris : deux minutes plus tard, c'est déjà le lendemain
  assert.equal(trialDay("2026-11-20T22:59:00Z", new Date("2026-11-20T23:01:00Z")), 1);
});

test("étape courante", () => {
  assert.equal(currentStep(0), "J0");
  assert.equal(currentStep(2), "J1");
  assert.equal(currentStep(3), "J3");
  assert.equal(currentStep(4), "J3");
  assert.equal(currentStep(6), "J5");
  assert.equal(currentStep(7), "J7");
  assert.equal(currentStep(12), "J7");
});

test("J1 sans score : aucun chiffre ; avec score : phrase factuelle", () => {
  assert.doesNotMatch(step(base, "J1").text, /\d/);
  const t = step({ ...base, oldSiteMobileScore: 38 }, "J1").text;
  assert.match(t, /Google note votre ancien site 38\/100 sur mobile/);
});

test("J5 contient le bilan, les formules et le drapeau lien de paiement", () => {
  const s = step(base, "J5");
  assert.ok(s.text.includes(base.report));
  assert.match(s.text, /Essentiel 49 €\/mois/);
  assert.match(s.text, /Premium 89 €\/mois \(sans badge, modifications à la demande par WhatsApp\)/);
  assert.ok(s.text.includes("Je vous envoie le lien pour continuer si vous le souhaitez."));
  assert.equal(s.missingPaymentLink, true);
  assert.equal(step(base, "J0").missingPaymentLink, undefined);
});

test("salutation avec et sans prénom", () => {
  assert.ok(step(base, "J0").text.startsWith("Bonjour,\n"));
  assert.ok(step({ ...base, contactName: "Marie" }, "J0").text.startsWith("Bonjour Marie,\n"));
});

test("due et sent", () => {
  const seq = buildSequence({ ...base, now: new Date("2026-11-24T12:00:00Z"), sentSteps: ["J0"] }); // jour 4
  assert.deepEqual(seq.map((s) => s.due), [true, true, true, false, false]);
  assert.deepEqual(seq.map((s) => s.sent), [true, false, false, false, false]);
});

test("J7 : date de fin en mots, signature simple", () => {
  const t = step(base, "J7").text;
  assert.match(t, /se termine le 27 novembre/);
  assert.ok(t.endsWith("À bientôt,\nVitro"));
  assert.doesNotMatch(t, /L'équipe/);
});

test("aucune URL autre que siteUrl", () => {
  for (const s of buildSequence({ ...base, oldSiteMobileScore: 40 })) {
    const urls = s.text.match(/https?:\/\/\S+/g) ?? [];
    for (const u of urls) assert.equal(u.replace(/[»).,]+$/, ""), base.siteUrl);
    assert.doesNotMatch(s.text, /apercu=1/);
  }
  assert.ok(step(base, "J3").text.includes("Chez Test à Lyon"));
});
