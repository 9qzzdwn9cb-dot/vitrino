import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDomain } from "./domain.ts";

const reserved = ["vitro.test", "marque.com"];

test("retire schéma, chemin, port, point final et www", () => {
  const r = normalizeDomain(" HTTPS://WWW.Boulangerie-Martin.fr:443/accueil?x=1. ", reserved);
  assert.deepEqual(r, { ok: true, apex: "boulangerie-martin.fr", canonical: "www.boulangerie-martin.fr" });
});

test("domaine nu et sous-domaine", () => {
  assert.deepEqual(normalizeDomain("martin.fr", reserved), { ok: true, apex: "martin.fr", canonical: "www.martin.fr" });
  assert.equal(normalizeDomain("martin.fr.", reserved).ok, true);
});

test("refus : vide, non-ASCII, IP, localhost, un label, invalide, trop long", () => {
  for (const bad of ["", "   ", "café.fr", "127.0.0.1", "localhost", "foo.localhost", "martin", "-a.fr", "a_b.fr", "a..fr", "martin.123", "[::1]"]) {
    assert.equal(normalizeDomain(bad, reserved).ok, false, bad);
  }
  assert.equal(normalizeDomain(`${"a".repeat(64)}.fr`, reserved).ok, false);
  assert.equal(normalizeDomain(`${"a".repeat(60)}.`.repeat(5) + "fr", reserved).ok, false);
  const r = normalizeDomain("café.fr", reserved);
  assert.ok(!r.ok && r.message.includes("punycode"));
});

test("punycode accepté", () => {
  assert.equal(normalizeDomain("xn--caf-dma.fr", reserved).ok, true);
});

test("domaines réservés et leurs sous-domaines refusés", () => {
  assert.equal(normalizeDomain("vitro.test", reserved).ok, false);
  assert.equal(normalizeDomain("www.vitro.test", reserved).ok, false);
  assert.equal(normalizeDomain("martin.vitro.test", reserved).ok, false);
  assert.equal(normalizeDomain("marque.com", reserved).ok, false);
  assert.equal(normalizeDomain("notvitro.test", reserved).ok, true);
});

test("normalizeDomain : sous-domaine refusé, extensions à deux niveaux acceptées, www répétés retirés", () => {
  const sub = normalizeDomain("blog.martin.fr", []);
  assert.equal(sub.ok, false);
  assert.deepEqual(normalizeDomain("www.www.martin.fr", []), { ok: true, apex: "martin.fr", canonical: "www.martin.fr" });
  assert.deepEqual(normalizeDomain("salon.asso.fr", []), { ok: true, apex: "salon.asso.fr", canonical: "www.salon.asso.fr" });
  assert.equal(normalizeDomain("a.salon.asso.fr", []).ok, false);
});
