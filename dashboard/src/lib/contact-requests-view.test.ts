import assert from "node:assert/strict";
import { test } from "node:test";

import { countNewContacts, mailHref, newContactsLabel, sortContacts, telHref, type ContactRequest } from "./contact-requests-view.ts";

const row = (id: string, createdAt: string, status: ContactRequest["status"]): ContactRequest => ({
  id, createdAt, name: "N", businessName: null, phone: null, email: null, message: "Bonjour bonjour", status, handledAt: null,
});

test("sortContacts : nouveaux d'abord, puis date décroissante, sans muter", () => {
  const list = [row("a", "2026-12-01T10:00:00Z", "HANDLED"), row("b", "2026-12-02T10:00:00Z", "NEW"), row("c", "2026-12-03T10:00:00Z", "HANDLED"), row("d", "2026-11-30T10:00:00Z", "NEW")];
  assert.deepEqual(sortContacts(list).map((r) => r.id), ["b", "d", "c", "a"]);
  assert.equal(list[0].id, "a");
});

test("countNewContacts ne compte que les NEW", () => {
  assert.equal(countNewContacts([{ status: "NEW" }, { status: "SPAM" }, { status: "NEW" }]), 2);
});

test("telHref nettoie le numéro et garde le + initial", () => {
  assert.equal(telHref("+33 6 12 34 56 78"), "tel:+33612345678");
  assert.equal(telHref("06.12.34.56.78"), "tel:0612345678");
  assert.equal(telHref(null), null);
  assert.equal(telHref("12"), null);
});

test("mailHref accepte une adresse plausible et refuse le reste", () => {
  assert.equal(mailHref(" a@b.fr "), "mailto:a@b.fr");
  assert.equal(mailHref("pas un mail"), null);
  assert.equal(mailHref(null), null);
});

test("newContactsLabel accorde au pluriel", () => {
  assert.equal(newContactsLabel(1), "1 nouveau message de contact");
  assert.equal(newContactsLabel(3), "3 nouveaux messages de contact");
});
