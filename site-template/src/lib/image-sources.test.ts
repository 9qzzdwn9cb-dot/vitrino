import assert from "node:assert/strict";
import { test } from "node:test";

import { imageSources } from "./image-sources.ts";

const S = "https://abc.supabase.co";
const U = `${S}/storage/v1/object/public/site-media/boulangerie/hero.webp`;

test("photo du bucket : srcSet 400/800/original", () => {
  assert.deepEqual(imageSources(U, S), {
    src: U,
    srcSet: `${S}/storage/v1/object/public/site-media/boulangerie/hero-400.webp 400w, ${S}/storage/v1/object/public/site-media/boulangerie/hero-800.webp 800w, ${U} 1600w`,
  });
});
test("supabaseUrl avec / final", () => {
  assert.equal(imageSources(U, `${S}/`).srcSet?.includes("hero-400.webp 400w"), true);
});
test("URL externe", () => {
  const u = "https://lh3.googleusercontent.com/a.webp";
  assert.deepEqual(imageSources(u, S), { src: u });
});
test("autre bucket", () => {
  const u = `${S}/storage/v1/object/public/autre/x.webp`;
  assert.deepEqual(imageSources(u, S), { src: u });
  assert.notEqual(imageSources(u, S, "autre").srcSet, undefined);
});
test("suffixe déjà présent", () => {
  for (const n of ["-400", "-800"]) {
    const u = `${S}/storage/v1/object/public/site-media/a/hero${n}.webp`;
    assert.deepEqual(imageSources(u, S), { src: u });
  }
});
test("query string, autre extension", () => {
  assert.deepEqual(imageSources(`${U}?v=2`, S), { src: `${U}?v=2` });
  const j = `${S}/storage/v1/object/public/site-media/a/x.jpg`;
  assert.deepEqual(imageSources(j, S), { src: j });
});
