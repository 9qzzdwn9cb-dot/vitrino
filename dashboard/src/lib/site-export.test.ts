import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSiteExport, collectPhotoUrls, exportFilename, zipFilenameFrom } from "./site-export.ts";

const M = "https://x.supabase.co/storage/v1/object/public/site-media/id";
test("photos : URL site-media uniques, parcours récursif, autres liens ignorés", () => {
  const cfg = {
    hero: { image: `${M}/hero.webp`, title: "Bienvenue sur http://non", ctaLink: "https://www.planity.com/x" },
    gallery: [{ src: `${M}/b.webp` }, { src: `${M}/hero.webp` }, { src: "https://images.unsplash.com/photo-1?w=1600" }],
    deep: { a: [{ b: [`${M}/c.webp`, "javascript:alert(1)", "https://espace dans.fr/storage/v1/object/public/x"] }] },
    n: 3,
    z: null,
  };
  assert.deepEqual(collectPhotoUrls(cfg), [`${M}/hero.webp`, `${M}/b.webp`, `${M}/c.webp`]);
  assert.deepEqual(collectPhotoUrls(null), []);
});

test("nom de fichier assaini", () => {
  assert.equal(exportFilename("boulangerie-dupont"), "boulangerie-dupont-donnees-site.json");
  assert.equal(exportFilename('../a"b\r\nc'), "a-b-c-donnees-site.json");
  assert.equal(exportFilename("///"), "site-donnees-site.json");
});

test("forme de l'export, avec et sans demandes de devis", () => {
  const business = { name: "Chez Dupont", slug: "chez-dupont", customDomain: null };
  const ok = buildSiteExport({ now: new Date("2026-11-30T10:00:00Z"), business, siteConfig: { hero: { image: `${M}/x.webp` } }, quoteRequests: [] });
  assert.deepEqual(Object.keys(ok), ["exportedAt", "business", "siteConfig", "photos", "quoteRequests"]);
  assert.equal(ok.exportedAt, "2026-11-30T10:00:00.000Z");
  assert.deepEqual(ok.photos, [`${M}/x.webp`]);
  const ko = buildSiteExport({ now: new Date(), business, siteConfig: {}, quoteRequests: null });
  assert.equal(ko.quoteRequestsError, true);
  assert.equal(ko.quoteRequests, null);
});

test("archive .zip : nom validé d'après Content-Disposition, sinon site.zip", () => {
  assert.equal(zipFilenameFrom('attachment; filename="boulangerie-site-2026-12-08.zip"'), "boulangerie-site-2026-12-08.zip");
  assert.equal(zipFilenameFrom('attachment; filename="../x.zip"'), "site.zip");
  assert.equal(zipFilenameFrom(null), "site.zip");
});
