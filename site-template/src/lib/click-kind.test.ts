import assert from "node:assert/strict";
import { test } from "node:test";
import { clickKind, trackFor } from "./click-kind.ts";

test("data-track explicite prioritaire, valeurs exactes", () => {
  assert.equal(clickKind("https://planity.com/x", "BOOKING"), "BOOKING");
  assert.equal(clickKind("tel:+33612345678", "DIRECTIONS"), "DIRECTIONS");
  assert.equal(clickKind("tel:+33612345678", "booking"), "CALL");
  assert.equal(clickKind("https://x.fr", "AUTRE"), null);
});

test("tel: et vcf", () => {
  assert.equal(clickKind("tel:+33612345678"), "CALL");
  assert.equal(clickKind("/contact.vcf"), "CONTACT");
  assert.equal(clickKind("https://a.fr/contact.vcf", null, "a.fr"), "CONTACT");
  assert.equal(clickKind("https://autre.fr/contact.vcf", null, "a.fr"), null);
});

test("autres liens ignorés", () => {
  assert.equal(clickKind("mailto:a@b.fr"), null);
  assert.equal(clickKind("https://planity.com/x"), null);
  assert.equal(clickKind("/#devis"), null);
});

test("trackFor", () => {
  assert.equal(trackFor("https://planity.com/x"), "BOOKING");
  assert.equal(trackFor("tel:+33612345678"), undefined);
  assert.equal(trackFor("mailto:a@b.fr"), undefined);
});
