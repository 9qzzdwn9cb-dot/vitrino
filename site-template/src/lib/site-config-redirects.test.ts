import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSiteConfig } from "./site-config.ts";

const base = {
  theme: { primaryColor: "#112233", secondaryColor: "#445566", fontStyle: "modern" },
  hero: { headline: "Titre", subheadline: "Sous-titre", ctaText: "Appeler", ctaLink: "tel:+33102030405", heroImage: "https://x.fr/a.webp" },
  socialProof: { rating: 4.5, reviewCount: 10, featuredReviews: [] },
  servicesOrMenu: [{ name: "Pain" }],
  practicalInfo: { hours: ["Lundi : 9h-18h"], address: "1 rue A, Paris", googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=x" },
  legal: { companyName: "Martin", siret: "12345678901234", address: "1 rue A", contact: "+33102030405" },
  flashBanner: { text: "Congés", kind: "closure", endsOn: "2999-01-01" },
};

test("redirections invalides : les entrées valides et le reste du config sont conservés", () => {
  const cfg = parseSiteConfig({ ...base, redirects: { "/ok": "/#faq", "/Bad": "/", "/x": "https://evil.fr" } }, "t");
  assert.ok(cfg);
  assert.deepEqual(cfg.redirects, { "/ok": "/#faq" });
  assert.ok(cfg.flashBanner);
});

test("redirections toutes invalides : retirées, bandeau conservé", () => {
  const cfg = parseSiteConfig({ ...base, redirects: { "/Bad": "/" } }, "t");
  assert.ok(cfg);
  assert.equal(cfg.redirects, null);
  assert.ok(cfg.flashBanner);
});
