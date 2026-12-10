import assert from "node:assert/strict";
import { test } from "node:test";
import { dnsGuide, type DomainInspection } from "./dns-guide.ts";

const empty = { a: [], aaaa: [], cname: [] };
function inspection(over: Partial<DomainInspection> = {}): DomainInspection {
  return {
    domain: "martin.fr",
    canonical: "www.martin.fr",
    provider: { key: "ovh", label: "OVHcloud" },
    registrar: "OVH",
    nameservers: ["dns1.ovh.net"],
    records: { apex: { ...empty, a: ["1.2.3.4"] }, www: { ...empty } },
    hasMail: false,
    target: "cname.vitro.test",
    status: "PENDING",
    problems: [],
    notes: [],
    checkedAt: "2026-11-25T10:00:00Z",
    ...over,
  };
}

test("CNAME www vers la cible, fournisseur connu", () => {
  const g = dnsGuide(inspection(), "Vitro");
  assert.deepEqual(g.recordsToCreate, [{ type: "CNAME", name: "www", value: "cname.vitro.test" }]);
  assert.deepEqual(g.recordsToRemove, []);
  assert.ok(g.steps.some((s) => s.includes("OVHcloud : Noms de domaine → martin.fr → onglet « Zone DNS »")));
  assert.ok(g.apexRedirect.includes("Redirigez martin.fr vers https://www.martin.fr (redirection permanente / 301)"));
  assert.ok(g.apexRedirect.includes("OVHcloud"));
});

test("cible absente : rien à créer, message explicite", () => {
  const g = dnsGuide(inspection({ target: null, status: "NO_TARGET" }), "Vitro");
  assert.deepEqual(g.recordsToCreate, []);
  assert.ok(g.steps[0].includes("Cible non configurée"));
  assert.ok(!g.merchantMessage.includes("null"));
});

test("fournisseur inconnu : étapes génériques", () => {
  const g = dnsGuide(inspection({ provider: { key: "other", label: "Autre" } }), "Vitro");
  assert.ok(g.steps.some((s) => s.includes("zone DNS")));
  assert.ok(g.apexRedirect.includes("votre registrar"));
  assert.ok(!g.steps.some((s) => s.includes("OVHcloud")));
});

test("A/AAAA et CNAME étranger sur www à supprimer, bon CNAME conservé", () => {
  const g = dnsGuide(
    inspection({ records: { apex: { ...empty }, www: { a: ["1.1.1.1"], aaaa: ["::1"], cname: ["autre.example."] } } }),
    "Vitro",
  );
  assert.deepEqual(g.recordsToRemove.map((r) => r.type), ["A", "AAAA", "CNAME"]);
  const ok = dnsGuide(inspection({ records: { apex: { ...empty }, www: { ...empty, cname: ["CNAME.vitro.test."] } } }), "Vitro");
  assert.deepEqual(ok.recordsToRemove, []);
});

test("MX : phrase présente seulement si messagerie", () => {
  const phrase = "Ne modifiez pas les lignes MX (messagerie).";
  assert.ok(dnsGuide(inspection({ hasMail: true }), "Vitro").steps.includes(phrase));
  assert.ok(!dnsGuide(inspection({ hasMail: false }), "Vitro").steps.includes(phrase));
});

test("message commerçant : valeurs exactes, vouvoiement, signature, sans lien raccourci", () => {
  const m = dnsGuide(inspection({ hasMail: true }), "Vitro").merchantMessage;
  assert.ok(m.includes("« cname.vitro.test »"));
  assert.ok(m.includes("https://www.martin.fr"));
  assert.ok(m.includes("MX"));
  assert.ok(m.trim().endsWith("Vitro"));
  assert.ok(!/bit\.ly|tinyurl/.test(m));
});
