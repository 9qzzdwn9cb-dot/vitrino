import assert from "node:assert/strict";
import { test } from "node:test";
import { base64UrlToBytes, deviceLabel, endpointSchema, safeClickPath, subscriptionSchema } from "./push-client.ts";

test("base64url -> octets (sans remplissage, - et _)", () => {
  assert.deepEqual([...base64UrlToBytes("-_8")], [251, 255]);
  assert.deepEqual([...base64UrlToBytes("SGk")], [72, 105]);
  assert.deepEqual([...base64UrlToBytes("SGk=")], [72, 105]);
});

test("base64url invalide : lève", () => {
  assert.throws(() => base64UrlToBytes("a+b/"), /invalide/);
  assert.throws(() => base64UrlToBytes(""), /invalide/);
});

test("chemin de clic : relatif uniquement", () => {
  assert.equal(safeClickPath("/commerces/abc#devis"), "/commerces/abc#devis");
  assert.equal(safeClickPath("/"), "/");
  assert.equal(safeClickPath("//evil.com"), "/");
  assert.equal(safeClickPath("/\\evil.com"), "/");
  assert.equal(safeClickPath("https://evil.com"), "/");
  assert.equal(safeClickPath("commerces"), "/");
  assert.equal(safeClickPath(undefined), "/");
});

test("libellé d'appareil", () => {
  assert.equal(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "iPhone");
  assert.equal(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "Mac");
  assert.equal(deviceLabel("???"), "Appareil");
});

test("schéma d'abonnement", () => {
  const ok = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "k", auth: "a" }, label: "iPhone" };
  assert.equal(subscriptionSchema.safeParse(ok).success, true);
  assert.equal(subscriptionSchema.safeParse({ ...ok, endpoint: "http://x.com/a" }).success, false);
  assert.equal(subscriptionSchema.safeParse({ ...ok, expirationTime: null }).success, false);
  assert.equal(subscriptionSchema.safeParse({ ...ok, label: "" }).success, false);
  assert.equal(subscriptionSchema.safeParse({ ...ok, label: "x".repeat(81) }).success, false);
  assert.equal(endpointSchema.safeParse("not a url").success, false);
});
