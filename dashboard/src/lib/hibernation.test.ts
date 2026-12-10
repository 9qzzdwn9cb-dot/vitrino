import assert from "node:assert/strict";
import { test } from "node:test";
import { hibernationLabel, hibernationSince } from "./hibernation.ts";

const START = "2026-11-20T10:00:00Z"; // J+0 = 20 novembre (Paris)

test("veille à partir de minuit Paris qui ouvre J+8", () => {
  assert.equal(hibernationSince("TRIAL", START, new Date("2026-11-27T22:59:00Z")), null); // 23h59 le 27 = J+7
  assert.equal(hibernationSince("TRIAL", START, new Date("2026-11-27T23:00:00Z")), "2026-11-28"); // 00h00 le 28
});

test("jamais en veille hors essai ou sans date", () => {
  assert.equal(hibernationSince("ACTIVE", START, new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(hibernationSince("TRIAL", null, new Date("2027-01-01T00:00:00Z")), null);
});

test("libellé en français", () => {
  assert.equal(hibernationLabel("TRIAL", START, new Date("2026-12-01T10:00:00Z")), "Site en veille depuis le 28 novembre");
  assert.equal(hibernationLabel("TRIAL", START, new Date("2026-11-22T10:00:00Z")), null);
});
