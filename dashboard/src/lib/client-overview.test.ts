import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityLabel,
  commitmentsLabel,
  domainLabel,
  domainState,
  isIncomplete,
  modificationsLabel,
  riskOf,
  sortByRisk,
  subscriptionLabel,
  totals,
  totalsLabel,
  type OverviewInput,
} from "./client-overview.ts";

const NOW = new Date("2026-12-01T10:00:00+01:00");
const zeroClicks = { calls: 0, directions: 0, bookings: 0, clicks30: 5 };

const client = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  status: "ACTIVE",
  plan: "PREMIUM",
  trialDay: null,
  clientSince: "2026-01-10T10:00:00Z",
  visits30: 100,
  visitsLast3: 10,
  clicks: zeroClicks,
  modifications: 0,
  commitments: { open: 0, late: 0 },
  reportSent: true,
  domain: { domain: null, confirmedAt: null },
  ...over,
});
const trial = (over: Partial<OverviewInput> = {}): OverviewInput =>
  client({ status: "TRIAL", plan: null, trialDay: 2, clientSince: null, reportSent: null, ...over });

test("client sain : aucun risque", () => {
  assert.deepEqual(riskOf(client(), NOW), { level: null, reasons: [] });
});

test("PAST_DUE : élevé", () => {
  assert.deepEqual(riskOf(client({ status: "PAST_DUE" }), NOW), { level: "élevé", reasons: ["Paiement en échec"] });
});

test("délais en retard : élevé, pluriel", () => {
  assert.deepEqual(riskOf(client({ commitments: { open: 2, late: 1 } }), NOW).reasons, ["1 délai en retard"]);
  assert.deepEqual(riskOf(client({ commitments: { open: 2, late: 2 } }), NOW).reasons, ["2 délais en retard"]);
  assert.equal(riskOf(client({ commitments: { open: 2, late: 0 } }), NOW).level, null);
});

test("aucun clic : seulement si client depuis 30 jours (29 non, 30 oui)", () => {
  const noClick = { calls: 0, directions: 0, bookings: 0, clicks30: 0 };
  // 2026-12-01 - 30 jours = 2026-11-01
  assert.equal(riskOf(client({ clicks: noClick, clientSince: "2026-11-01T12:00:00+01:00" }), NOW).level, "élevé");
  assert.equal(riskOf(client({ clicks: noClick, clientSince: "2026-11-02T12:00:00+01:00" }), NOW).level, null);
  assert.equal(riskOf(client({ clicks: noClick, clientSince: null }), NOW).level, null);
  assert.equal(riskOf(client({ clicks: { ...noClick, clicks30: 1 } }), NOW).level, null);
});

test("essai : J+3 non, J+4 oui ; sans visite 3 jours seulement", () => {
  assert.equal(riskOf(trial({ trialDay: 3, visitsLast3: 0 }), NOW).level, null);
  assert.deepEqual(riskOf(trial({ trialDay: 4, visitsLast3: 0 }), NOW), { level: "à surveiller", reasons: ["Essai sans visite depuis 3 jours"] });
  assert.equal(riskOf(trial({ trialDay: 4, visitsLast3: 1 }), NOW).level, null);
});

test("quota Essentiel : 1 non, 2 oui ; Premium jamais", () => {
  assert.equal(riskOf(client({ plan: "ESSENTIEL", modifications: 1 }), NOW).level, null);
  assert.deepEqual(riskOf(client({ plan: "ESSENTIEL", modifications: 2 }), NOW).reasons, ["Quota de modifications dépassé"]);
  assert.equal(riskOf(client({ plan: null, modifications: 2 }), NOW).level, "à surveiller");
  assert.equal(riskOf(client({ plan: "PREMIUM", modifications: 9 }), NOW).level, null);
});

test("visites 30 jours : 19 oui, 20 non ; client depuis moins de 30 jours non", () => {
  assert.equal(riskOf(client({ visits30: 19 }), NOW).level, "à surveiller");
  assert.equal(riskOf(client({ visits30: 20 }), NOW).level, null);
  assert.equal(riskOf(client({ visits30: 0, clientSince: "2026-11-20T10:00:00Z" }), NOW).level, null);
  assert.equal(riskOf(trial({ visits30: 0, trialDay: 2 }), NOW).level, null);
});

test("élevé liste aussi les raisons à surveiller", () => {
  const r = riskOf(client({ status: "PAST_DUE", plan: null, modifications: 3 }), NOW);
  assert.equal(r.level, "élevé");
  assert.deepEqual(r.reasons, ["Paiement en échec", "Quota de modifications dépassé"]);
});

test("données null : aucune règle déclenchée, mais « incomplètes »", () => {
  const blind = client({ visits30: null, visitsLast3: null, clicks: null, modifications: null, commitments: null, reportSent: null, domain: null, plan: null });
  assert.deepEqual(riskOf(blind, NOW), { level: null, reasons: [] });
  assert.equal(isIncomplete(blind), true);
  assert.equal(isIncomplete(client()), false);
  assert.equal(riskOf(trial({ trialDay: 6, visitsLast3: null }), NOW).level, null);
  // PAST_DUE reste élevé même sans autre donnée
  assert.equal(riskOf(client({ status: "PAST_DUE", commitments: null }), NOW).level, "élevé");
});

test("domaine : 3 états", () => {
  assert.equal(domainState({ domain: null, confirmedAt: null }), "NONE");
  assert.equal(domainState({ domain: "", confirmedAt: null }), "NONE");
  assert.equal(domainState({ domain: "www.x.fr", confirmedAt: null }), "PENDING");
  assert.equal(domainState({ domain: "www.x.fr", confirmedAt: "2026-11-05T10:00:00Z" }), "ACTIVE");
  assert.equal(domainLabel({ domain: null, confirmedAt: null }), "Aucun domaine");
  assert.equal(domainLabel({ domain: "www.x.fr", confirmedAt: null }), "www.x.fr — redirection non confirmée");
  assert.equal(domainLabel({ domain: "www.x.fr", confirmedAt: "2026-11-05T10:00:00Z" }), "www.x.fr — redirection active depuis le 05/11/2026");
  assert.equal(domainLabel(null), "Domaine indisponible");
});

test("libellés : abonnement, demandes, activité, pluriels", () => {
  assert.equal(subscriptionLabel({ status: "TRIAL", plan: null, trialDay: 3, clientSince: null }), "Essentiel · essai J+3");
  assert.equal(subscriptionLabel({ status: "ACTIVE", plan: "PREMIUM", trialDay: null, clientSince: "2026-11-03T10:00:00Z" }), "Premium · client depuis le 03/11/2026");
  assert.equal(subscriptionLabel({ status: "ACTIVE", plan: null, trialDay: null, clientSince: null }), "Essentiel");
  assert.equal(modificationsLabel(null, 1), "1 / 1 modification ce mois-ci");
  assert.equal(modificationsLabel("ESSENTIEL", 2), "2 / 1 modifications ce mois-ci — quota dépassé");
  assert.equal(modificationsLabel("PREMIUM", 3), "3 modifications ce mois-ci");
  assert.equal(modificationsLabel("PREMIUM", 1), "1 modification ce mois-ci");
  assert.equal(modificationsLabel("PREMIUM", null), "Modifications indisponibles");
  assert.equal(commitmentsLabel(null), "Délais indisponibles");
  assert.equal(commitmentsLabel({ open: 0, late: 0 }), "Aucun délai en cours");
  assert.equal(commitmentsLabel({ open: 3, late: 1 }), "3 délais en cours dont 1 en retard");
  assert.equal(activityLabel({ visits30: 412, calls: 23, directions: 15, bookings: 4, clicks30: 50 }), "412 visites · 23 appels · 15 itinéraires · 4 réservations");
  assert.equal(activityLabel({ visits30: 1, calls: 1, directions: 1, bookings: 1, clicks30: 3 }), "1 visite · 1 appel · 1 itinéraire · 1 réservation");
  assert.equal(activityLabel({ visits30: 0, calls: 0, directions: 0, bookings: 0, clicks30: 0 }), "0 visite");
});

const row = (id: string, status: "TRIAL" | "ACTIVE" | "PAST_DUE", level: "élevé" | "à surveiller" | null, trialDay: number | null = null) => ({
  id,
  name: id,
  status,
  trialDay,
  risk: { level, reasons: [] as string[] },
});

test("tri : impayés, élevé, à surveiller, puis ordre sortClients", () => {
  const out = sortByRisk([
    row("c", "ACTIVE", null),
    row("w", "ACTIVE", "à surveiller"),
    row("t", "TRIAL", null, 5),
    row("h", "ACTIVE", "élevé"),
    row("p2", "PAST_DUE", null),
    row("p1", "PAST_DUE", "élevé"),
  ]);
  assert.deepEqual(out.map((r) => r.id), ["p1", "p2", "h", "w", "t", "c"]);
});

test("totaux et en-tête, singulier / pluriel", () => {
  const rows = [row("a", "TRIAL", null), row("b", "ACTIVE", "élevé"), row("c", "ACTIVE", null), row("d", "PAST_DUE", "élevé")];
  const t = totals(rows);
  assert.deepEqual(t, { trials: 1, clients: 2, pastDue: 1, highRisk: 2 });
  assert.equal(totalsLabel(t), "1 essai · 2 clients · 1 impayé");
  assert.equal(totalsLabel({ trials: 2, clients: 1, pastDue: 3, highRisk: 0 }), "2 essais · 1 client · 3 impayés");
});
