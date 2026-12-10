import assert from "node:assert/strict";
import { test } from "node:test";

import { findRedirect, isKnownRoute, normalizeRequestPath, redirectsSchema, sanitizeRedirects } from "./redirects.ts";

test("normalizeRequestPath : minuscules, sans / final, accueil = null", () => {
  assert.equal(normalizeRequestPath("/Nos-Produits/"), "/nos-produits");
  assert.equal(normalizeRequestPath("/"), null);
  assert.equal(normalizeRequestPath("/%C3%89quipe"), "/équipe");
  assert.equal(normalizeRequestPath("/%E0%A4%A"), null);
});

test("isKnownRoute", () => {
  for (const p of ["/", "/mentions-legales", "/devis", "/devis/merci", "/devis/erreur", "/devis/x", "/contact.vcf", "/styles"]) {
    assert.equal(isKnownRoute(p), true, p);
  }
  assert.equal(isKnownRoute("/nos-produits"), false);
  assert.equal(isKnownRoute("/devisx"), false);
});

test("findRedirect ignore le prototype", () => {
  const map = { "/carte": "/#services" };
  assert.equal(findRedirect(map, "/carte"), "/#services");
  assert.equal(findRedirect(map, "/autre"), null);
  assert.equal(findRedirect(map, "/constructor"), null);
  assert.equal(findRedirect(null, "/carte"), null);
});

test("schéma : accepte les cas valides", () => {
  assert.equal(redirectsSchema.safeParse({ "/carte": "/#services", "/contact": "/#infos", "/ml": "/mentions-legales", "/a": "/" }).success, true);
});

test("schéma : refuse source ou destination invalide", () => {
  for (const key of ["/Carte", "/carte/", "carte", "/a?b", "/a b", "/a%20b", "/devis", "/devis/x", "/api/x", "/_next/x", "/styles", "/contact.vcf", "/mentions-legales", "/"]) {
    assert.equal(redirectsSchema.safeParse({ [key]: "/" }).success, false, key);
  }
  for (const dest of ["https://evil.fr", "//evil.fr", "/#autre", "/carte", ""]) {
    assert.equal(redirectsSchema.safeParse({ "/x": dest }).success, false, dest);
  }
});

test("schéma : plus de 200 entrées refusé", () => {
  const big = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`/p${i}`, "/"]));
  assert.equal(redirectsSchema.safeParse(big).success, false);
});

test("sanitizeRedirects ignore les entrées invalides", () => {
  assert.deepEqual(sanitizeRedirects({ "/ok": "/#faq", "/Bad": "/", "/x": "https://a.fr" }), { "/ok": "/#faq" });
  assert.equal(sanitizeRedirects({ "/Bad": "/" }), null);
  assert.equal(sanitizeRedirects(null), null);
  assert.equal(sanitizeRedirects([]), null);
});

test("normalizeRequestPath : NFC après décodage", () => {
  assert.equal(normalizeRequestPath("/e%CC%81quipe"), "/équipe");
});

test("isKnownRoute : /api et /_next", () => {
  for (const p of ["/api", "/api/x", "/_next", "/_next/static/a"]) assert.equal(isKnownRoute(p), true, p);
  assert.equal(isKnownRoute("/apipe"), false);
});
