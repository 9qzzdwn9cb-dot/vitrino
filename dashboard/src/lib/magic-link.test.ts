import assert from "node:assert/strict";
import { test } from "node:test";

import { parseMagicLink } from "./magic-link.ts";

const PROJECT = "https://abcdefgh.supabase.co";
const HASH = "pkce_0123456789abcdef0123456789abcdef";

test("lien Supabase du projet accepté", () => {
  const url = `${PROJECT}/auth/v1/verify?token=${HASH}&type=magiclink&redirect_to=https://qg.example.fr/auth/callback`;
  assert.deepEqual(parseMagicLink(url, PROJECT), { tokenHash: HASH, type: "magiclink" });
  assert.deepEqual(parseMagicLink(`  ${url}\n`, PROJECT + "/"), { tokenHash: HASH, type: "magiclink" });
});

test("autre hôte, http, autre chemin ou autre type refusés", () => {
  const q = `?token=${HASH}&type=magiclink`;
  assert.equal(parseMagicLink(`https://evil.supabase.co/auth/v1/verify${q}`, PROJECT), null);
  assert.equal(parseMagicLink(`https://abcdefgh.supabase.co.evil.fr/auth/v1/verify${q}`, PROJECT), null);
  assert.equal(parseMagicLink(`http://abcdefgh.supabase.co/auth/v1/verify${q}`, PROJECT), null);
  assert.equal(parseMagicLink(`${PROJECT}/auth/v1/other${q}`, PROJECT), null);
  assert.equal(parseMagicLink(`${PROJECT}/auth/v1/verify?token=${HASH}&type=recovery`, PROJECT), null);
  assert.equal(parseMagicLink(`${PROJECT}/auth/v1/verify?type=magiclink`, PROJECT), null);
  assert.equal(parseMagicLink(`${PROJECT}/auth/v1/verify?token=a%20b%3Cscript%3E&type=magiclink`, PROJECT), null);
  assert.equal(parseMagicLink("pas une adresse", PROJECT), null);
});
