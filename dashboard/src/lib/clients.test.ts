import assert from "node:assert/strict";
import { test } from "node:test";
import { contactActions, isE164, isFrenchMobile, sortClients, type ClientRow } from "./clients.ts";

const row = (id: string, status: ClientRow["status"], trialDay: number | null = null): ClientRow => ({ id, name: id, status, trialDay });

test("tri : impayés, essais (jour décroissant), clients", () => {
  const out = sortClients([row("c", "ACTIVE"), row("t1", "TRIAL", 1), row("p", "PAST_DUE"), row("t5", "TRIAL", 5), row("a", "ACTIVE")]);
  assert.deepEqual(out.map((r) => r.id), ["p", "t5", "t1", "a", "c"]);
});

test("formats de numéro", () => {
  assert.ok(isE164("+33612345678"));
  assert.ok(!isE164("0612345678"));
  assert.ok(isFrenchMobile("+33712345678"));
  assert.ok(!isFrenchMobile("+33145678901"));
});

const OPEN = new Date("2026-11-25T10:00:00+01:00"); // mercredi 10h Paris
const CLOSED = new Date("2026-11-28T10:00:00+01:00"); // samedi

test("contact : fenêtre d'appel et mobile", () => {
  assert.deepEqual(contactActions({ phone: "+33612345678", optedOut: false, dncUnreadable: false, now: OPEN }), { call: true, callLater: false, whatsapp: true });
  assert.deepEqual(contactActions({ phone: "+33145678901", optedOut: false, dncUnreadable: false, now: OPEN }), { call: true, callLater: false, whatsapp: false });
  assert.deepEqual(contactActions({ phone: "+33612345678", optedOut: false, dncUnreadable: false, now: CLOSED }), { call: false, callLater: true, whatsapp: true });
  assert.deepEqual(contactActions({ phone: null, optedOut: false, dncUnreadable: false, now: OPEN }), { call: false, callLater: false, whatsapp: false });
});

test("contact : opposition et liste illisible = aucun bouton", () => {
  const none = { call: false, callLater: false, whatsapp: false };
  assert.deepEqual(contactActions({ phone: "+33612345678", optedOut: true, dncUnreadable: false, now: OPEN }), none);
  assert.deepEqual(contactActions({ phone: "+33612345678", optedOut: false, dncUnreadable: true, now: OPEN }), none);
});
