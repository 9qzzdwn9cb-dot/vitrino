import assert from "node:assert/strict";
import { test } from "node:test";
import { smsQrSvg, svgDataUrl } from "./qr.ts";

test("SVG non vide pour un lien de 600 caractères", () => {
  const svg = smsQrSvg(`sms:+33612345678?&body=${"a".repeat(577)}`);
  assert.equal(svg.length > 0, true);
  assert.match(svg, /^<svg/);
});

test("lien vide : lève une erreur", () => {
  assert.throws(() => smsQrSvg(""), /vide/);
});

test("data-URL base64", () => {
  assert.match(svgDataUrl("<svg/>"), /^data:image\/svg\+xml;base64,/);
});
