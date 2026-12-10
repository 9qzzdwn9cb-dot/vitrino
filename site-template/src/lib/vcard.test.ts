import assert from "node:assert/strict";
import { test } from "node:test";

import { buildVcard, escapeVcardText, foldLine } from "./vcard.ts";

const base = { name: "Boulangerie Dahlia", phone: "+33612345678", address: "1 rue A, 75001 Paris", url: "https://dahlia.vitro.test" };

test("buildVcard : structure, CRLF, téléphone et adresse", () => {
  const v = buildVcard(base);
  assert.ok(v.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\n"));
  assert.ok(v.endsWith("END:VCARD\r\n"));
  assert.ok(!/[^\r]\n/.test(v));
  assert.ok(v.includes("FN:Boulangerie Dahlia\r\n"));
  assert.ok(v.includes("ORG:Boulangerie Dahlia\r\n"));
  assert.ok(v.includes("TEL;TYPE=WORK,VOICE:+33612345678\r\n"));
  assert.ok(v.includes("ADR;TYPE=WORK:;;1 rue A\\, 75001 Paris;;;;\r\n"));
  assert.ok(v.includes("URL:https://dahlia.vitro.test\r\n"));
});

test("buildVcard : sans téléphone ni adresse", () => {
  const v = buildVcard({ ...base, phone: null, address: null });
  assert.ok(!v.includes("TEL"));
  assert.ok(!v.includes("ADR"));
});

test("escapeVcardText : \\ , ; et retours à la ligne", () => {
  assert.equal(escapeVcardText("a\\b,c;d\ne\r\nf"), "a\\\\b\\,c\;d\\ne\\nf");
});

test("buildVcard : accents conservés", () => {
  assert.ok(buildVcard({ ...base, name: "Café Été" }).includes("FN:Café Été\r\n"));
});

test("foldLine : 75 octets max, caractères UTF-8 jamais coupés, dépliable", () => {
  const long = "ADR;TYPE=WORK:;;" + "é".repeat(120);
  const folded = foldLine(long);
  const lines = folded.split("\r\n");
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(new TextEncoder().encode(line).length <= 75);
  assert.ok(lines.slice(1).every((l) => l.startsWith(" ")));
  assert.equal(lines[0] + lines.slice(1).map((l) => l.slice(1)).join(""), long);
});
