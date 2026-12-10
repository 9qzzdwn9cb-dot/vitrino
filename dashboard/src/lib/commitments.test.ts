import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canCancel,
  commitmentActions,
  compareTodayActions,
  createInputSchema,
  formatRemaining,
  isoToParisLocal,
  parisLocalToIso,
  parseCommitmentsView,
  quotaState,
  receivedAtError,
  type CommitmentItem,
  type CommitmentsView,
} from "./commitments.ts";
import type { TodayAction } from "./today.ts";

const UUID = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-01T10:00:00Z");

const item = (over: Partial<CommitmentItem>): CommitmentItem => ({
  id: UUID,
  businessId: UUID2,
  businessName: "Boulangerie Martin",
  kind: "MODIFICATION",
  label: "Modification de contenu",
  receivedAt: "2026-12-01T08:00:00Z",
  dueAt: "2026-12-04T08:00:00Z",
  note: null,
  messageId: null,
  doneAt: null,
  overdue: false,
  ...over,
});

test("saisie en heure de Paris -> UTC (hiver et été)", () => {
  assert.equal(parisLocalToIso("2026-12-01T10:30"), "2026-12-01T09:30:00.000Z");
  assert.equal(parisLocalToIso("2026-07-01T10:30"), "2026-07-01T08:30:00.000Z");
});

test("heure inexistante au passage à l'heure d'été : refusée", () => {
  assert.equal(parisLocalToIso("2026-03-29T02:30"), null);
  assert.equal(parisLocalToIso("2026-03-29T03:30"), "2026-03-29T01:30:00.000Z");
  assert.equal(parisLocalToIso("pas une date"), null);
});

test("aller-retour Paris", () => {
  assert.equal(isoToParisLocal("2026-12-01T09:30:00Z"), "2026-12-01T10:30");
  assert.equal(isoToParisLocal("2026-12-31T23:30:00Z"), "2027-01-01T00:30");
});

test("date de réception : pas dans le futur, pas avant 30 jours", () => {
  assert.equal(receivedAtError("2026-12-01T09:00:00Z", NOW), null);
  assert.equal(receivedAtError("2026-12-01T10:01:00Z", NOW), null); // tolérance 2 min
  assert.match(receivedAtError("2026-12-01T10:05:00Z", NOW) ?? "", /futur/);
  assert.match(receivedAtError("2026-10-30T10:00:00Z", NOW) ?? "", /30 jours/);
  assert.equal(receivedAtError("2026-11-02T10:00:00Z", NOW), null);
});

test("zod de création : kinds, note, commerce requis hors violation", () => {
  const base = { businessId: UUID, kind: "MODIFICATION", receivedAtLocal: "2026-12-01T10:00" } as const;
  assert.ok(createInputSchema.safeParse(base).success);
  assert.ok(createInputSchema.safeParse({ ...base, kind: "AUTRE" }).error);
  assert.ok(createInputSchema.safeParse({ ...base, receivedAtLocal: "2026-12-01 10:00" }).error);
  assert.ok(createInputSchema.safeParse({ ...base, businessId: null }).error);
  assert.ok(createInputSchema.safeParse({ ...base, businessId: null, kind: "DATA_BREACH" }).success);
  assert.ok(createInputSchema.safeParse({ ...base, note: "x".repeat(501) }).error);
  assert.ok(createInputSchema.safeParse({ ...base, note: "x".repeat(500) }).success);
  assert.ok(createInputSchema.safeParse({ ...base, note: "ok\u0007" }).error);
  assert.ok(createInputSchema.safeParse({ ...base, note: "ligne 1\nligne 2" }).success);
  assert.ok(createInputSchema.safeParse({ ...base, note: "" }).success);
  assert.ok(createInputSchema.safeParse({ ...base, messageId: "pas-un-uuid" }).error);
});

test("temps restant et dépassement", () => {
  assert.equal(formatRemaining("2026-12-02T14:00:00Z", NOW), "1 j 4 h");
  assert.equal(formatRemaining("2026-12-02T10:00:00Z", NOW), "1 j");
  assert.equal(formatRemaining("2026-12-01T15:20:00Z", NOW), "5 h 20 min");
  assert.equal(formatRemaining("2026-12-01T10:45:00Z", NOW), "45 min");
  assert.equal(formatRemaining("2026-12-01T07:00:00Z", NOW), "dépassé de 3 h");
  assert.equal(formatRemaining("2026-12-01T09:59:40Z", NOW), "dépassé de moins d’1 min");
});

test("annulation possible moins de 24 h, jamais si fait", () => {
  assert.equal(canCancel(item({ receivedAt: "2026-12-01T00:00:00Z" }), NOW), true);
  assert.equal(canCancel(item({ receivedAt: "2026-11-29T00:00:00Z" }), NOW), false);
  assert.equal(canCancel(item({ receivedAt: "2026-11-29T00:00:00Z", createdAt: "2026-12-01T09:00:00Z" }), NOW), true);
  assert.equal(canCancel(item({ doneAt: "2026-12-01T09:00:00Z" }), NOW), false);
  assert.equal(canCancel(item({ receivedAt: "2026-12-01T00:00:00Z", kind: "CONTENT_REMOVAL" }), NOW), true);
  assert.equal(canCancel(item({ receivedAt: "2026-12-01T00:00:00Z", kind: "DATA_BREACH", businessId: null }), NOW), false);
  assert.equal(canCancel(item({ receivedAt: "2026-12-01T00:00:00Z", kind: "RIGHTS_REQUEST" }), NOW), false);
});

test("quota Essentiel : alerte à partir de la 2e modification, rien en Premium", () => {
  assert.deepEqual(quotaState({ plan: null, monthModifications: 1 }), { shown: true, count: 1, exceeded: false });
  assert.equal(quotaState({ plan: "ESSENTIEL", monthModifications: 2 }).exceeded, true);
  assert.equal(quotaState({ plan: "PREMIUM", monthModifications: 5 }).shown, false);
  assert.equal(quotaState({ plan: null, monthModifications: null }).shown, false);
});

test("lecture de la réponse du backend", () => {
  const ok: CommitmentsView = { items: [item({})], monthModifications: 0, plan: null };
  assert.ok(parseCommitmentsView(ok));
  assert.equal(parseCommitmentsView({ items: [{ id: "x" }] }), null);
  assert.equal(parseCommitmentsView(null), null);
});

test("Aujourd'hui : ouverts seulement, triés par échéance, retard distingué", () => {
  const view: CommitmentsView = {
    monthModifications: null,
    plan: null,
    items: [
      item({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", dueAt: "2026-12-03T10:00:00Z" }),
      item({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", dueAt: "2026-12-01T12:00:00Z" }),
      item({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", dueAt: "2026-11-30T10:00:00Z", overdue: true }),
      item({ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", dueAt: "2026-11-29T10:00:00Z", doneAt: "2026-11-29T09:00:00Z" }),
      item({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", kind: "DATA_BREACH", businessId: null, businessName: null, dueAt: "2026-12-02T10:00:00Z" }),
    ],
  };
  const actions = commitmentActions(view, NOW);
  assert.deepEqual(
    actions.map((a) => a.key),
    ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"].map((k) => `commitment-${k}`),
  );
  assert.equal(actions[0].kind, "COMMITMENT_LATE");
  assert.equal(actions[1].kind, "COMMITMENT");
  assert.equal(actions[2].href, "/obligations");
  assert.equal(actions[2].businessName, "Violation de données");
  assert.equal(actions[1].href, `/commerces/${UUID2}`);
  assert.deepEqual(commitmentActions(null, NOW), []);
});

test("tri de la page : priorité puis échéance croissante pour les délais", () => {
  const priority = { REPLY: 0, COMMITMENT_LATE: 0.5, COMMITMENT: 1.5, FOLLOW_UP: 4 } as unknown as Record<TodayAction["kind"], number>;
  const mk = (kind: TodayAction["kind"], at: string): TodayAction => ({ kind, key: kind + at, businessId: null, businessName: null, href: "/", at, detail: null });
  const sorted = [
    mk("FOLLOW_UP", "2026-12-01T01:00:00Z"),
    mk("COMMITMENT", "2026-12-03T00:00:00Z"),
    mk("COMMITMENT", "2026-12-02T00:00:00Z"),
    mk("REPLY", "2026-12-01T00:00:00Z"),
    mk("COMMITMENT_LATE", "2026-11-30T00:00:00Z"),
  ].sort((a, b) => compareTodayActions(a, b, priority));
  assert.deepEqual(
    sorted.map((a) => a.kind + a.at.slice(5, 10)),
    ["REPLY12-01", "COMMITMENT_LATE11-30", "COMMITMENT12-02", "COMMITMENT12-03", "FOLLOW_UP12-01"],
  );
});
