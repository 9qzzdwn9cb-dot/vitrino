import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSitePhotos, focalMapSchema, MAX_FOCAL_POINTS, nudgePoint, objectPosition, pointFromClick, readFocalPoints } from "./focal.ts";

const rect = { left: 100, top: 50, width: 200, height: 100 };

test("pointFromClick : pourcentages arrondis", () => {
  assert.deepEqual(pointFromClick(rect, 200, 100), { x: 50, y: 50 });
  assert.deepEqual(pointFromClick(rect, 110, 87), { x: 5, y: 37 });
  assert.deepEqual(pointFromClick(rect, 101, 51), { x: 1, y: 1 });
});

test("pointFromClick : borné 0..100 hors de la vignette", () => {
  assert.deepEqual(pointFromClick(rect, 0, 0), { x: 0, y: 0 });
  assert.deepEqual(pointFromClick(rect, 900, 900), { x: 100, y: 100 });
});

test("pointFromClick : vignette sans taille = centre", () => {
  assert.deepEqual(pointFromClick({ left: 0, top: 0, width: 0, height: 0 }, 5, 5), { x: 50, y: 50 });
});

test("nudgePoint : pas de 5, borné", () => {
  assert.deepEqual(nudgePoint({ x: 50, y: 50 }, 1, -1), { x: 55, y: 45 });
  assert.deepEqual(nudgePoint({ x: 98, y: 2 }, 1, -1), { x: 100, y: 0 });
});

test("objectPosition", () => {
  assert.equal(objectPosition({ x: 20, y: 80 }), "20% 80%");
  assert.equal(objectPosition(undefined), "50% 50%");
});

const A = "https://x.supabase.co/a.webp";
const B = "https://x.supabase.co/b.webp";
const C = "https://x.supabase.co/c.webp";

test("buildSitePhotos : dédoublonnage et rôles", () => {
  const photos = buildSitePhotos({
    hero: { heroImage: A },
    gallery: [{ url: A, alt: "x" }, { url: B, alt: "y" }, { url: B, alt: "y" }],
    servicesOrMenu: [{ name: "Baguette", image: B }, { name: "Tarte", image: C }, { name: "Sans image" }, { name: "Http", image: "http://z/a.jpg" }],
  });
  assert.deepEqual(photos, [
    { url: A, roles: ["Photo principale", "Galerie"] },
    { url: B, roles: ["Galerie", "Baguette"] },
    { url: C, roles: ["Tarte"] },
  ]);
});

test("buildSitePhotos : config illisible = aucune photo", () => {
  assert.deepEqual(buildSitePhotos(null), []);
  assert.deepEqual(buildSitePhotos({ hero: 3, gallery: "x" }), []);
});

test("readFocalPoints : garde les points valides des images utilisées", () => {
  const photos = buildSitePhotos({ hero: { heroImage: A } });
  assert.deepEqual(readFocalPoints({ focalPoints: { [A]: { x: 10, y: 20 }, [B]: { x: 1, y: 1 } } }, photos), { [A]: { x: 10, y: 20 } });
  assert.deepEqual(readFocalPoints({ focalPoints: { [A]: { x: 101, y: 20 } } }, photos), {});
  assert.deepEqual(readFocalPoints({}, photos), {});
});

test("focalMapSchema : bornes, entiers, https, max 45", () => {
  assert.ok(focalMapSchema.safeParse({ [A]: { x: 0, y: 100 } }).success);
  assert.ok(!focalMapSchema.safeParse({ [A]: { x: 101, y: 0 } }).success);
  assert.ok(!focalMapSchema.safeParse({ [A]: { x: -1, y: 0 } }).success);
  assert.ok(!focalMapSchema.safeParse({ [A]: { x: 1.5, y: 0 } }).success);
  assert.ok(!focalMapSchema.safeParse({ "http://a/b": { x: 1, y: 0 } }).success);
  assert.ok(!focalMapSchema.safeParse({ "pas une url": { x: 1, y: 0 } }).success);
  const many: Record<string, { x: number; y: number }> = {};
  for (let i = 0; i < MAX_FOCAL_POINTS; i++) many[`https://a/${i}`] = { x: 1, y: 1 };
  assert.ok(focalMapSchema.safeParse(many).success);
  many["https://a/extra"] = { x: 1, y: 1 };
  assert.ok(!focalMapSchema.safeParse(many).success);
});
