import assert from "node:assert/strict";
import { test } from "node:test";

import { focalStyle, MAX_FOCAL_POINTS, sanitizeFocalPoints } from "./focal.ts";
import { parseSiteConfig } from "./site-config.ts";

const URL_A = "https://x.supabase.co/storage/v1/object/public/site-media/a.webp";

test("focalStyle : point présent", () => {
  assert.deepEqual(focalStyle({ focalPoints: { [URL_A]: { x: 30, y: 70 } } }, URL_A), { objectPosition: "30% 70%" });
  assert.deepEqual(focalStyle({ focalPoints: { [URL_A]: { x: 0, y: 100 } } }, URL_A), { objectPosition: "0% 100%" });
});

test("focalStyle : absent, null ou autre image = undefined", () => {
  assert.equal(focalStyle({}, URL_A), undefined);
  assert.equal(focalStyle({ focalPoints: null }, URL_A), undefined);
  assert.equal(focalStyle({ focalPoints: { [URL_A]: { x: 1, y: 2 } } }, "https://x.supabase.co/b.webp"), undefined);
  assert.equal(focalStyle({ focalPoints: { [URL_A]: { x: 1, y: 2 } } }, null), undefined);
});

test("sanitizeFocalPoints : ignore les entrées invalides et plafonne à 45", () => {
  assert.equal(sanitizeFocalPoints("x"), null);
  assert.equal(sanitizeFocalPoints([]), null);
  assert.deepEqual(sanitizeFocalPoints({ [URL_A]: { x: 10, y: 20 }, "http://a/b": { x: 1, y: 1 }, "https://c/d": { x: 101, y: 5 }, "https://e/f": { x: 1.5, y: 5 } }), {
    [URL_A]: { x: 10, y: 20 },
  });
  const many: Record<string, { x: number; y: number }> = {};
  for (let i = 0; i < 60; i++) many[`https://a/${i}`] = { x: 1, y: 1 };
  assert.equal(Object.keys(sanitizeFocalPoints(many) ?? {}).length, MAX_FOCAL_POINTS);
});

test("site_config : focalPoints facultatif et tolérant", () => {
  const base = {
    theme: { primaryColor: "#112233", secondaryColor: "#445566", fontStyle: "modern" },
    hero: { headline: "Titre", subheadline: "Sous-titre", ctaText: "Appeler", ctaLink: "tel:+33612345678", heroImage: URL_A },
    socialProof: { rating: 4.5, reviewCount: 10, featuredReviews: [] },
    servicesOrMenu: [{ name: "Pain" }],
    gallery: [],
    practicalInfo: { hours: ["Lundi : 9h-18h"], address: "1 rue A", googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=1" },
    legal: { companyName: "Boulangerie", siret: "12345678901234", address: "1 rue A", contact: "+33612345678" },
  };
  assert.equal(parseSiteConfig(base, "t")?.focalPoints ?? null, null);
  assert.deepEqual(parseSiteConfig({ ...base, focalPoints: { [URL_A]: { x: 20, y: 80 } } }, "t")?.focalPoints, { [URL_A]: { x: 20, y: 80 } });
  assert.equal(parseSiteConfig({ ...base, focalPoints: null }, "t")?.focalPoints ?? null, null);
  const bad = parseSiteConfig({ ...base, focalPoints: { [URL_A]: { x: 500, y: "a" } } }, "t");
  assert.ok(bad, "un cadrage invalide ne fait pas perdre le site");
  assert.equal(bad.focalPoints ?? null, null);
});
