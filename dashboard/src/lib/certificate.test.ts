import assert from "node:assert/strict";
import { test } from "node:test";

import { certificateAction, certificateNote, parseCertificate } from "./certificate.ts";

test("parseCertificate : réponse du backend validée", () => {
  const ok = { domain: "www.a.fr", state: "pending", hostnameStatus: "pending", sslStatus: "pending_validation", errors: [] };
  assert.deepEqual(parseCertificate(ok), ok);
  assert.equal(parseCertificate({ ...ok, state: "inconnu" }), null);
  assert.equal(parseCertificate(null), null);
});

test("certificateAction et certificateNote", () => {
  assert.equal(certificateAction("missing"), "create");
  assert.equal(certificateAction("pending"), "recheck");
  assert.equal(certificateAction("error"), "recheck");
  assert.equal(certificateAction("active"), null);
  assert.equal(certificateAction("disabled"), null);
  assert.match(certificateNote("unavailable"), /injoignable/);
  assert.match(certificateNote("pending"), /CNAME/);
});
