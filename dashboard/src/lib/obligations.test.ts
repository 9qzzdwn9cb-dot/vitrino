import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatDue,
  formatEuros,
  formatLongDate,
  obligationActions,
  parseEuroAmount,
  parseObligationsView,
  stateLabel,
  vatGaugeLabel,
  vatPercent,
  type ObligationItem,
  type ObligationsView,
} from "./obligations.ts";

const item = (over: Partial<ObligationItem>): ObligationItem => ({
  kind: "urssaf",
  period: "2026-Q4",
  title: "Déclaration URSSAF",
  detail: "détail",
  dueOn: "2026-12-15",
  daysLeft: 7,
  state: "soon",
  doneOn: null,
  amountCents: null,
  needsAmount: true,
  certainty: "high",
  sourceUrl: "https://www.autoentrepreneur.urssaf.fr/",
  verifiedOn: "2026-11-30",
  ...over,
});

const view = (items: ObligationItem[]): ObligationsView => ({
  today: "2026-12-08",
  settings: { companyCreatedOn: "2026-01-05", urssafPeriodicity: "QUARTERLY", domainRenewalOn: null },
  items,
  vat: { year: 2026, revenueCents: 1_000_000, baseThresholdCents: 3_750_000, upperThresholdCents: 4_125_000, level: "ok", note: "ok" },
  missing: [],
});

test("formatDue", () => {
  assert.equal(formatDue(item({ daysLeft: 7 })), "dans 7 jours");
  assert.equal(formatDue(item({ daysLeft: 1 })), "demain");
  assert.equal(formatDue(item({ daysLeft: 0, state: "due_today" })), "aujourd’hui");
  assert.equal(formatDue(item({ daysLeft: -3, state: "overdue" })), "en retard de 3 jours");
  assert.equal(formatDue(item({ daysLeft: -1, state: "overdue" })), "en retard de 1 jour");
  assert.equal(formatDue(item({ dueOn: null, daysLeft: null, state: "pending" })), "avant la mise en production");
  assert.equal(formatDue(item({ state: "done" })), "fait");
});

test("libellés d'état et dates", () => {
  assert.equal(stateLabel("overdue"), "En retard");
  assert.equal(stateLabel("done"), "Fait");
  assert.equal(formatLongDate("2026-12-15"), "mardi 15 décembre 2026");
});

test("montants", () => {
  assert.equal(formatEuros(123456).replace(/\s/g, " "), "1 234,56 €");
  assert.equal(parseEuroAmount("1 234,56"), 123456);
  assert.equal(parseEuroAmount("1234.5"), 123450);
  assert.equal(parseEuroAmount("0"), 0);
  assert.equal(parseEuroAmount("12 €"), 1200);
  assert.equal(parseEuroAmount("1 000 000"), 100_000_000);
  assert.equal(parseEuroAmount("1 000 000,01"), null);
  assert.equal(parseEuroAmount("-5"), null);
  assert.equal(parseEuroAmount(""), null);
  assert.equal(parseEuroAmount("abc"), null);
  assert.equal(parseEuroAmount("1,234"), null);
});

test("jauge TVA", () => {
  const v = view([]).vat;
  assert.match(vatGaugeLabel(v).replace(/\s/g, " "), /10 000,00 € encaissés en 2026 sur 37 500,00 €/);
  assert.ok(Math.abs(vatPercent(v) - (1_000_000 / 4_125_000) * 100) < 1e-9);
  assert.equal(vatPercent({ ...v, revenueCents: 9_999_999 }), 100);
});

test("parse strict de la réponse API", () => {
  assert.ok(parseObligationsView(view([item({})])));
  assert.equal(parseObligationsView({ ...view([]), extra: 1 }), null);
  assert.equal(parseObligationsView({ ...view([]), today: "demain" }), null);
  assert.equal(parseObligationsView(null), null);
  assert.equal(parseObligationsView(view([item({ state: "bizarre" as never })])), null);
});

test("actions « Aujourd'hui » : retard, jour J, bientôt ; ni faits, ni à venir, ni sans date", () => {
  const actions = obligationActions(
    view([
      item({ kind: "a", state: "overdue", daysLeft: -2, dueOn: "2026-12-06" }),
      item({ kind: "b", state: "due_today", daysLeft: 0, dueOn: "2026-12-08" }),
      item({ kind: "c", state: "soon", daysLeft: 5, dueOn: "2026-12-13" }),
      item({ kind: "d", state: "upcoming", daysLeft: 40 }),
      item({ kind: "e", state: "done" }),
      item({ kind: "f", state: "pending", dueOn: null, daysLeft: null }),
    ]),
  );
  assert.deepEqual(actions.map((a) => a.key), ["obligation-a-2026-Q4", "obligation-b-2026-Q4", "obligation-c-2026-Q4"]);
  assert.equal(actions[0].kind, "OBLIGATION");
  assert.equal(actions[0].href, "/obligations");
  assert.equal(actions[0].detail, "en retard de 2 jours");
  assert.deepEqual(obligationActions(null), []);
});
