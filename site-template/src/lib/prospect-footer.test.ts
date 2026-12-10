import assert from "node:assert/strict";
import { test } from "node:test";
import { prospectFooter } from "./prospect-footer.ts";

test("démo de prospect : notice, confidentialité et opposition", () => {
  for (const status of ["GENERATED", "READY_TO_SEND"] as const) {
    assert.deepEqual(prospectFooter(status), { notice: true, privacy: true, optOut: true });
  }
});

test("essai : confidentialité seule", () => {
  assert.deepEqual(prospectFooter("TRIAL"), { notice: false, privacy: true, optOut: false });
});

test("client : inchangé", () => {
  for (const status of ["ACTIVE", "PAST_DUE"] as const) {
    assert.deepEqual(prospectFooter(status), { notice: false, privacy: false, optOut: false });
  }
});
