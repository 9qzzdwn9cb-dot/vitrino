import assert from "node:assert/strict";
import { test } from "node:test";

import { demoRedirectLocation, domainRedirectOf } from "./domain-redirect.ts";

const base = { requestHost: "martin.vitro.test", pathname: "/", preview: false, domainRedirect: "www.martin.fr" };

test("domainRedirectOf : seulement confirmé et domaine valide", () => {
  assert.equal(domainRedirectOf({ domain_redirect: true, custom_domain: "WWW.Martin.fr" }), "www.martin.fr");
  assert.equal(domainRedirectOf({ domain_redirect: false, custom_domain: "www.martin.fr" }), null);
  assert.equal(domainRedirectOf({ custom_domain: "www.martin.fr" }), null);
  assert.equal(domainRedirectOf({ domain_redirect: true, custom_domain: null }), null);
  assert.equal(domainRedirectOf({ domain_redirect: true, custom_domain: "pas un domaine/../x" }), null);
  assert.equal(domainRedirectOf({ domain_redirect: "true", custom_domain: "www.martin.fr" }), null);
  assert.equal(domainRedirectOf(null), null);
});

test("301 : chemin conservé, query retirée", () => {
  assert.equal(demoRedirectLocation(base), "https://www.martin.fr/");
  assert.equal(demoRedirectLocation({ ...base, pathname: "/Devis/" }), "https://www.martin.fr/Devis");
  assert.equal(demoRedirectLocation({ ...base, pathname: "/a%3Fb" }), "https://www.martin.fr/a%3Fb");
  assert.equal(demoRedirectLocation({ ...base, pathname: "//evil.com/x" }), null);
});

test("mentions légales redirigées aussi", () => {
  assert.equal(demoRedirectLocation({ ...base, pathname: "/mentions-legales" }), "https://www.martin.fr/mentions-legales");
});

test("aperçu fondateur non redirigé", () => {
  assert.equal(demoRedirectLocation({ ...base, preview: true }), null);
});

test("domaine du client ou sans confirmation : pas de redirection", () => {
  assert.equal(demoRedirectLocation({ ...base, requestHost: "www.martin.fr" }), null);
  assert.equal(demoRedirectLocation({ ...base, domainRedirect: null }), null);
});

test("chemin illisible : pas de redirection", () => {
  assert.equal(demoRedirectLocation({ ...base, pathname: "/%E0%A4%A" }), null);
});
