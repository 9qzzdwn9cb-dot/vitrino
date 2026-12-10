import assert from "node:assert/strict";
import { test } from "node:test";

import { formatParisDate } from "./paris-date.ts";

test("formatParisDate : jour de Paris, pas d'UTC", () => {
  assert.equal(formatParisDate("2026-12-01T23:30:00Z"), "02/12/2026");
  assert.equal(formatParisDate("2026-07-14T10:00:00+00:00"), "14/07/2026");
  assert.equal(formatParisDate("n'importe quoi"), null);
});
