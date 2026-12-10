import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTrialReport, dateInWords } from "./trial-report.ts";

const base = { businessName: "Chez Test", since: "2026-11-20", visits: 0, calls: 0, directions: 0, bookings: 0, contacts: 0, quotes: 0 };

test("rapport complet", () => {
  const r = buildTrialReport({ ...base, visits: 41, calls: 12, directions: 5, bookings: 3, contacts: 1, quotes: 2 });
  assert.equal(
    r.text,
    "Bonjour, depuis la mise en ligne de votre site le 20 novembre : 41 visites, 12 personnes ont cliqué pour vous appeler, 5 ont demandé l'itinéraire, 3 ont cliqué pour réserver, 1 a enregistré votre contact et 2 demandes de devis sont arrivées.",
  );
  assert.equal(r.weak, false);
});

test("zéros retirés", () => {
  const r = buildTrialReport({ ...base, visits: 10, calls: 4, quotes: 2 });
  assert.equal(r.text, "Bonjour, depuis la mise en ligne de votre site le 20 novembre : 10 visites, 4 personnes ont cliqué pour vous appeler et 2 demandes de devis sont arrivées.");
});

test("singuliers", () => {
  const r = buildTrialReport({ ...base, visits: 1, calls: 1, directions: 1, bookings: 1, contacts: 1, quotes: 1 });
  assert.match(r.text, /: 1 visite, 1 personne a cliqué pour vous appeler, 1 a demandé l'itinéraire, 1 a cliqué pour réserver, 1 a enregistré votre contact et 1 demande de devis est arrivée\.$/);
});

test("un seul élément", () => {
  assert.equal(buildTrialReport({ ...base, visits: 41 }).text, "Bonjour, depuis la mise en ligne de votre site le 20 novembre : 41 visites.");
  assert.equal(buildTrialReport({ ...base, visits: 7, quotes: 1 }).text.endsWith("7 visites et 1 demande de devis est arrivée."), true);
});

test("tout à zéro", () => {
  const r = buildTrialReport(base);
  assert.equal(r.text, "Bonjour, depuis la mise en ligne de votre site le 20 novembre, aucune visite n'a encore été enregistrée.");
  assert.equal(r.weak, true);
});

test("seuil de faiblesse et dates", () => {
  assert.equal(buildTrialReport({ ...base, visits: 4 }).weak, true);
  assert.equal(buildTrialReport({ ...base, visits: 5 }).weak, false);
  assert.equal(dateInWords("2026-12-01"), "1er décembre");
  assert.equal(dateInWords("2026-02-03"), "3 février");
});
