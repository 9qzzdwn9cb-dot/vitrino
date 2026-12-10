import assert from "node:assert/strict";
import { test } from "node:test";

import { notifyStatusText, parseNotifyEmail } from "./quote-notify.ts";

test("parseNotifyEmail : trim, minuscules, vide = effacer", () => {
  assert.deepEqual(parseNotifyEmail("  Contact@Boulangerie.FR "), { ok: true, email: "contact@boulangerie.fr" });
  assert.deepEqual(parseNotifyEmail("   "), { ok: true, email: null });
  assert.deepEqual(parseNotifyEmail(""), { ok: true, email: null });
});

test("parseNotifyEmail : refuse les adresses invalides ou trop longues", () => {
  assert.equal(parseNotifyEmail("pas-un-mail").ok, false);
  assert.equal(parseNotifyEmail(`${"a".repeat(250)}@b.fr`).ok, false);
  assert.equal(parseNotifyEmail(42).ok, false);
});

const NOW = Date.parse("2026-12-09T12:00:00Z");
const base = {
  sentDate: null,
  hasAddress: true,
  businessStatus: "TRIAL",
  status: "NEW" as const,
  attempts: 0,
  createdAt: "2026-12-09T11:55:00Z",
  now: NOW,
};

test("notifyStatusText : envoyée, sans adresse, en attente", () => {
  assert.equal(notifyStatusText({ ...base, sentDate: "09/12/2026 10:00" }), "Envoyée au commerçant le 09/12/2026 10:00");
  assert.equal(notifyStatusText({ ...base, hasAddress: false }), "Non envoyée : aucune adresse de réception");
  assert.equal(notifyStatusText(base), "Envoi en attente");
  assert.equal(notifyStatusText({ ...base, attempts: 2 }), "Envoi en échec, nouvel essai en cours");
});

test("notifyStatusText : plus d'« en attente » quand le serveur n'essaiera plus", () => {
  const stopped = "Non envoyée (échec ou trop ancienne)";
  assert.equal(notifyStatusText({ ...base, attempts: 5 }), stopped);
  assert.equal(notifyStatusText({ ...base, createdAt: "2026-12-08T16:00:00Z" }), stopped); // 20 h pile
  assert.equal(notifyStatusText({ ...base, createdAt: "pas une date" }), stopped);
  assert.equal(notifyStatusText({ ...base, status: "SPAM" }), "Non envoyée (demande traitée ou indésirable avant l'envoi)");
  assert.equal(notifyStatusText({ ...base, businessStatus: "CHURNED" }), "Non envoyée : le site n'est ni en essai ni client");
});
