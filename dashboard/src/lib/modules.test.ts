import assert from "node:assert/strict";
import { test } from "node:test";
import { MODULE_STATUS_LABELS, MODULE_STATUSES, buildPutBody, canToggle, isHttpsUrl, parseModules, statusTone } from "./modules.ts";

test("chaque statut a un libellé lisible", () => {
  for (const s of MODULE_STATUSES) assert.ok(MODULE_STATUS_LABELS[s].length > 0);
  assert.equal(MODULE_STATUS_LABELS.hidden_by_plan, "Masqué par la formule");
  assert.equal(statusTone("active"), "good");
  assert.equal(statusTone("expired"), "warn");
  assert.equal(statusTone("coming_soon"), "neutral");
  assert.equal(MODULE_STATUS_LABELS.scheduled, "Programmé");
  assert.equal(statusTone("scheduled"), "neutral");
});

test("corps du PUT : params omis quand vide", () => {
  assert.deepEqual(buildPutBody(true), { enabled: true });
  assert.deepEqual(buildPutBody(false, {}), { enabled: false });
  assert.deepEqual(buildPutBody(true, null), { enabled: true });
  assert.deepEqual(buildPutBody(true, { variant: "masonry-grid" }), { enabled: true, params: { variant: "masonry-grid" } });
});

test("interrupteur : bloqué si non réglable, bientôt ou indisponible éteint", () => {
  assert.equal(canToggle({ settable: false, status: "off", enabled: false }), false);
  assert.equal(canToggle({ settable: true, status: "coming_soon", enabled: false }), false);
  assert.equal(canToggle({ settable: true, status: "unavailable", enabled: false }), false);
  assert.equal(canToggle({ settable: true, status: "unavailable", enabled: true }), true);
  assert.equal(canToggle({ settable: true, status: "expired", enabled: true }), true);
});

test("parseModules écarte les entrées invalides", () => {
  const ok = { key: "faq", label: "FAQ", enabled: true, status: "active", message: "ok", params: { items: [] }, requires: ["v2"], settable: true };
  const res = parseModules({ modules: [ok, { ...ok, key: "inconnu" }, { ...ok, status: "zzz" }, null, { ...ok, key: "gallery", params: null, requires: [1, "x"] }] });
  assert.equal(res.length, 2);
  assert.equal(parseModules({ modules: [{ ...ok, status: "scheduled" }] })[0].status, "scheduled");
  assert.deepEqual(res[1].requires, ["x"]);
  assert.deepEqual(res[1].params, {});
  assert.deepEqual(parseModules(null), []);
  assert.deepEqual(parseModules({ modules: "x" }), []);
});

test("URL de réservation : https seulement", () => {
  assert.equal(isHttpsUrl("https://www.planity.com/x"), true);
  assert.equal(isHttpsUrl("http://planity.com"), false);
  assert.equal(isHttpsUrl("javascript:alert(1)"), false);
  assert.equal(isHttpsUrl("planity"), false);
});
