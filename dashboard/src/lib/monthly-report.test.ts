import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildMonthlyReport,
  monthlyReportActions,
  monthName,
  onlineAllOfMonth,
  parisMidnightUtc,
  pendingClients,
  reportMonth,
  WEAK_VISITS,
  type MonthlyReportInput,
} from "./monthly-report.ts";

const base: MonthlyReportInput = {
  visits: 412, calls: 23, directions: 15, bookings: 4, contacts: 2, quotes: 2,
  monthLabel: "novembre", prevMonthLabel: "octobre", prevVisits: 380, brandName: "Vitro",
};

test("mois résumé : le mois de Paris précédent", () => {
  const r = reportMonth(new Date("2026-12-01T10:00:00Z"));
  assert.deepEqual(r, { month: "2026-11", start: "2026-11-01", end: "2026-12-01", prevMonth: "2026-10", prevStart: "2026-10-01" });
});

test("janvier : décembre de l'année précédente", () => {
  const r = reportMonth(new Date("2027-01-15T10:00:00Z"));
  assert.equal(r.month, "2026-12");
  assert.equal(r.start, "2026-12-01");
  assert.equal(r.end, "2027-01-01");
  assert.equal(r.prevMonth, "2026-11");
});

test("février : janvier ; mars : février (28 jours, borne exclusive au 1er mars)", () => {
  assert.equal(reportMonth(new Date("2027-02-10T10:00:00Z")).month, "2027-01");
  const mars = reportMonth(new Date("2027-03-10T10:00:00Z"));
  assert.equal(mars.start, "2027-02-01");
  assert.equal(mars.end, "2027-03-01");
});

test("le jour de Paris décide : 30 nov 23h30 UTC = 1er déc Paris", () => {
  assert.equal(reportMonth(new Date("2026-11-30T23:30:00Z")).month, "2026-11");
  assert.equal(reportMonth(new Date("2026-11-30T22:30:00Z")).month, "2026-10");
});

test("minuit de Paris en UTC : hiver +1, été +2, changements d'heure", () => {
  assert.equal(parisMidnightUtc("2026-12-01").toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(parisMidnightUtc("2026-07-01").toISOString(), "2026-06-30T22:00:00.000Z");
  // Passage à l'heure d'été 2026 : dimanche 29 mars ; minuit du 1er avril = +2, du 1er mars = +1.
  assert.equal(parisMidnightUtc("2026-03-01").toISOString(), "2026-02-28T23:00:00.000Z");
  assert.equal(parisMidnightUtc("2026-04-01").toISOString(), "2026-03-31T22:00:00.000Z");
  // Passage à l'heure d'hiver : dimanche 25 octobre 2026 ; minuit du 1er octobre = +2, du 1er novembre = +1.
  assert.equal(parisMidnightUtc("2026-10-01").toISOString(), "2026-09-30T22:00:00.000Z");
  assert.equal(parisMidnightUtc("2026-11-01").toISOString(), "2026-10-31T23:00:00.000Z");
  // Le jour même du changement d'heure.
  assert.equal(parisMidnightUtc("2026-03-29").toISOString(), "2026-03-28T23:00:00.000Z");
  assert.equal(parisMidnightUtc("2026-10-25").toISOString(), "2026-10-24T22:00:00.000Z");
});

test("noms de mois", () => {
  assert.equal(monthName("2026-11"), "novembre");
  assert.equal(monthName("2026-12"), "décembre");
  assert.equal(monthName("2026-13"), null);
  assert.equal(monthName("novembre"), null);
});

test("texte complet avec comparaison et signature", () => {
  const { text, weak } = buildMonthlyReport(base);
  assert.equal(
    text,
    "Bonjour, voici le bilan de votre site en novembre : 412 visites (contre 380 en octobre), 23 personnes ont cliqué pour vous appeler, 15 ont demandé l'itinéraire, 4 ont cliqué pour réserver, 2 ont enregistré votre contact et 2 demandes de devis sont arrivées. Merci de votre confiance ! — Vitro",
  );
  assert.equal(weak, false);
});

test("singulier et valeurs à zéro omises", () => {
  const { text } = buildMonthlyReport({ ...base, visits: 30, calls: 1, directions: 0, bookings: 1, contacts: 0, quotes: 1, prevVisits: null, prevMonthLabel: null });
  assert.equal(
    text,
    "Bonjour, voici le bilan de votre site en novembre : 30 visites, 1 personne a cliqué pour vous appeler, 1 a cliqué pour réserver et 1 demande de devis est arrivée. Merci de votre confiance ! — Vitro",
  );
  assert.equal(buildMonthlyReport({ ...base, visits: 1, calls: 0, directions: 0, bookings: 0, contacts: 0, quotes: 0, prevVisits: null }).text.includes("1 visite."), true);
});

test("0 visite : phrase dédiée, pas de chiffre inventé", () => {
  const { text, weak } = buildMonthlyReport({ ...base, visits: 0, calls: 0, directions: 0, bookings: 0, contacts: 0, quotes: 0 });
  assert.equal(text, "Bonjour, voici le bilan de votre site : en novembre, aucune visite n'a été enregistrée. — Vitro");
  assert.equal(weak, true);
});

test("comparaison absente : aucune parenthèse ; présente avec 0 visite le mois d'avant", () => {
  assert.equal(buildMonthlyReport({ ...base, prevVisits: null, prevMonthLabel: null }).text.includes("contre"), false);
  assert.equal(buildMonthlyReport({ ...base, prevVisits: 0 }).text.includes("(contre 0 en octobre)"), true);
});

test("faible : 19 visites oui, 20 non", () => {
  assert.equal(WEAK_VISITS, 20);
  assert.equal(buildMonthlyReport({ ...base, visits: 19 }).weak, true);
  assert.equal(buildMonthlyReport({ ...base, visits: 20 }).weak, false);
});

test("jamais de prix ni de lien dans le texte", () => {
  const { text } = buildMonthlyReport(base);
  assert.equal(/https?:|www\.|€|\beuros?\b/i.test(text), false);
});

test("nom de marque en signature", () => {
  assert.ok(buildMonthlyReport({ ...base, brandName: "Marque Test" }).text.endsWith("— Marque Test"));
});

test("en ligne tout le mois précédent : début d'essai connu et au plus tard à minuit de Paris du 1er", () => {
  assert.equal(onlineAllOfMonth("2026-09-15T10:00:00Z", "2026-10-01"), true);
  assert.equal(onlineAllOfMonth("2026-09-30T22:00:00Z", "2026-10-01"), true); // minuit Paris pile (été)
  assert.equal(onlineAllOfMonth("2026-09-30T22:00:01Z", "2026-10-01"), false);
  assert.equal(onlineAllOfMonth("2026-10-01T08:00:00Z", "2026-10-01"), false);
  assert.equal(onlineAllOfMonth("2026-10-20T08:00:00Z", "2026-10-01"), false);
});

test("début d'essai inconnu ou illisible : pas de comparaison", () => {
  assert.equal(onlineAllOfMonth(null, "2026-10-01"), false);
  assert.equal(onlineAllOfMonth("pas une date", "2026-10-01"), false);
});

test("déjà envoyé exclu de « Aujourd'hui »", () => {
  const clients = [
    { id: "b", name: "Boulangerie" },
    { id: "a", name: "Atelier" },
    { id: "c", name: "Coiffeur" },
  ];
  const pending = pendingClients(clients, new Set(["a"]));
  assert.deepEqual(pending.map((c) => c.id), ["b", "c"]);
  const now = new Date("2026-12-03T10:00:00Z");
  const actions = monthlyReportActions(pending, "2026-11", now);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, "MONTHLY_REPORT");
  assert.equal(actions[0].businessName, "Bilans de novembre à envoyer (2)");
  assert.deepEqual(actions[0].links, [
    { label: "Boulangerie", href: "/commerces/b" },
    { label: "Coiffeur", href: "/commerces/c" },
  ]);
});

test("tous marqués envoyés : plus d'action", () => {
  const pending = pendingClients([{ id: "a", name: "Atelier" }], new Set(["a"]));
  assert.deepEqual(monthlyReportActions(pending, "2026-11", new Date()), []);
});
