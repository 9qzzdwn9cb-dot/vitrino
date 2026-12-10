import assert from "node:assert/strict";
import { test } from "node:test";

import { CONTACT_LIMITS, contactFormSchema } from "./contact-form.ts";

const valid = {
  name: "Camille Durand",
  business: "Boulangerie du Pré",
  phone: "06 12 34 56 78",
  email: "",
  message: "Bonjour, je voudrais voir une démo de site.",
};

test("contact : un envoi complet est accepté, champs normalisés", () => {
  const parsed = contactFormSchema.parse({ ...valid, email: "  Camille@Exemple.FR " });
  assert.equal(parsed.email, "camille@exemple.fr");
  assert.equal(parsed.phone, "06 12 34 56 78");
  assert.equal(parsed.business, "Boulangerie du Pré");
});

test("contact : le commerce est facultatif", () => {
  const parsed = contactFormSchema.parse({ ...valid, business: "" });
  assert.equal(parsed.business, undefined);
});

test("contact : téléphone seul ou e-mail seul suffisent, aucun des deux est refusé", () => {
  assert.ok(contactFormSchema.safeParse({ ...valid, phone: "", email: "a@b.fr" }).success);
  assert.ok(contactFormSchema.safeParse({ ...valid, phone: "0612345678", email: "" }).success);
  assert.equal(contactFormSchema.safeParse({ ...valid, phone: "", email: "" }).success, false);
});

test("contact : nom requis et borné", () => {
  assert.equal(contactFormSchema.safeParse({ ...valid, name: "   " }).success, false);
  assert.ok(contactFormSchema.safeParse({ ...valid, name: "a".repeat(CONTACT_LIMITS.name) }).success);
  assert.equal(contactFormSchema.safeParse({ ...valid, name: "a".repeat(CONTACT_LIMITS.name + 1) }).success, false);
});

test("contact : nom du commerce borné, sans caractère de contrôle", () => {
  assert.equal(contactFormSchema.safeParse({ ...valid, business: "a".repeat(CONTACT_LIMITS.business + 1) }).success, false);
  assert.equal(contactFormSchema.safeParse({ ...valid, business: "Pain\u0000" }).success, false);
});

test("contact : message entre 10 et 1000 caractères", () => {
  assert.equal(contactFormSchema.safeParse({ ...valid, message: "123456789" }).success, false);
  assert.ok(contactFormSchema.safeParse({ ...valid, message: "a".repeat(10) }).success);
  assert.ok(contactFormSchema.safeParse({ ...valid, message: "a".repeat(1000) }).success);
  assert.equal(contactFormSchema.safeParse({ ...valid, message: "a".repeat(1001) }).success, false);
});

test("contact : les retours à la ligne du message sont permis, pas les autres caractères de contrôle", () => {
  assert.ok(contactFormSchema.safeParse({ ...valid, message: "Bonjour,\nmerci de me rappeler." }).success);
  assert.equal(contactFormSchema.safeParse({ ...valid, message: "Bonjour\u0007 merci de me rappeler." }).success, false);
});

test("contact : téléphone et e-mail invalides refusés", () => {
  assert.equal(contactFormSchema.safeParse({ ...valid, phone: "abc" }).success, false);
  assert.equal(contactFormSchema.safeParse({ ...valid, phone: "", email: "pas-un-mail" }).success, false);
  assert.equal(contactFormSchema.safeParse({ ...valid, phone: "", email: "a@b<c>.fr" }).success, false);
});
