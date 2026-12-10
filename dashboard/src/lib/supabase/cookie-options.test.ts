import assert from "node:assert/strict";
import { test } from "node:test";

import { sessionCookieOptions } from "./cookie-options.ts";

test("Secure seulement en HTTPS", () => {
  assert.equal(sessionCookieOptions("https://qg.exemple.fr").secure, true);
  assert.equal(sessionCookieOptions("http://localhost:3001").secure, false);
  assert.equal(sessionCookieOptions(undefined).secure, false);
});
