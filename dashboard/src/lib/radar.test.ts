import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { prepareDncDigests, type DncKind } from "./dnc.ts";
import { buildRadar, type RadarBusiness } from "./radar.ts";

const NOW = new Date("2026-03-18T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const H = 3_600_000;
const D = 24 * H;
const day = (iso: string) => iso.slice(0, 10); // tests en milieu de journée : UTC = Paris pour le jour

function prospect(over: Partial<RadarBusiness> & { lastVisitAgo?: number }): RadarBusiness {
  const { lastVisitAgo = 30 * MIN, ...rest } = over;
  const lastAt = ago(lastVisitAgo);
  return {
    businessId: "p1",
    name: "Boulangerie Test",
    niche: "boulangerie",
    city: "Lyon",
    phone: "+33612345678",
    status: "READY_TO_SEND",
    statusChangedAt: null,
    visits: [{ day: day(lastAt), visits: 1, lastAt }],
    clicks: [],
    firstSent: ago(5 * D),
    lastMessageDirection: "OUTBOUND",
    optedOut: false,
    lastContact: null,
    ...rest,
  };
}
const heatOf = (b: RadarBusiness) => buildRadar([b], NOW, 7)[0]?.heat ?? null;

test("seuils de température : bornes 2 h / 24 h / 72 h", () => {
  assert.equal(heatOf(prospect({ lastVisitAgo: 2 * H - MIN })), "BRULANT");
  assert.equal(heatOf(prospect({ lastVisitAgo: 2 * H })), "CHAUD");
  assert.equal(heatOf(prospect({ lastVisitAgo: 24 * H - MIN })), "CHAUD");
  assert.equal(heatOf(prospect({ lastVisitAgo: 24 * H })), "TIEDE");
  assert.equal(heatOf(prospect({ lastVisitAgo: 72 * H - MIN })), "TIEDE");
  assert.equal(heatOf(prospect({ lastVisitAgo: 72 * H })), null);
});

test("retour sur 2 jours (< 72 h) : BRULANT", () => {
  const a = ago(30 * H);
  const b = ago(5 * H);
  const item = buildRadar([prospect({ visits: [{ day: day(a), visits: 2, lastAt: a }, { day: day(b), visits: 1, lastAt: b }] })], NOW, 7)[0];
  assert.equal(item.heat, "BRULANT");
  assert.equal(item.visitDays, 2);
  assert.equal(item.visits, 3);
});

test("visite moins de 10 min après l'envoi ignorée", () => {
  const sent = ago(1 * H);
  const early = new Date(Date.parse(sent) + 9 * MIN).toISOString();
  assert.equal(heatOf(prospect({ firstSent: sent, visits: [{ day: day(early), visits: 1, lastAt: early }] })), null);
  const ok = new Date(Date.parse(sent) + 10 * MIN).toISOString();
  assert.equal(heatOf(prospect({ firstSent: sent, visits: [{ day: day(ok), visits: 1, lastAt: ok }] })), "BRULANT");
});

test("appel CRM après la visite : exclu ; avant la visite : inclus", () => {
  assert.equal(heatOf(prospect({ lastVisitAgo: 3 * H, lastContact: ago(1 * H) })), null);
  assert.equal(heatOf(prospect({ lastVisitAgo: 3 * H, lastContact: ago(4 * H) })), "CHAUD");
});

test("réponse INBOUND, opt-out, SMS non envoyé, statuts fermés : exclus", () => {
  assert.equal(heatOf(prospect({ lastMessageDirection: "INBOUND" })), null);
  assert.equal(heatOf(prospect({ optedOut: true })), null);
  assert.equal(heatOf(prospect({ firstSent: null })), null);
  assert.equal(heatOf(prospect({ status: "DISCARDED" })), null);
  assert.equal(heatOf(prospect({ status: "CHURNED" })), null);
});

function trial(over: Partial<RadarBusiness> = {}): RadarBusiness {
  return { ...prospect({}), businessId: "t1", status: "TRIAL", statusChangedAt: ago(4 * D), firstSent: null, visits: [], ...over };
}

test("essai silencieux : aucune visite, ou dernière visite il y a 4 j", () => {
  const none = buildRadar([trial()], NOW, 7)[0];
  assert.equal(none.heat, "SILENCIEUX");
  assert.equal(none.lastAt, null);
  assert.equal(none.daysLeft, 3);
  const old = ago(4 * D - H);
  assert.equal(heatOf(trial({ statusChangedAt: ago(5 * D), visits: [{ day: day(old), visits: 2, lastAt: old }] })), "SILENCIEUX");
});

test("essai actif : visites et clics depuis le début de l'essai", () => {
  const v = ago(5 * H);
  const item = buildRadar(
    [
      trial({
        visits: [{ day: day(v), visits: 12, lastAt: v }],
        clicks: [
          { day: day(v), kind: "CALL", clicks: 2 },
          { day: day(v), kind: "DIRECTIONS", clicks: 1 },
          { day: day(ago(20 * D)), kind: "CALL", clicks: 9 },
        ],
      }),
    ],
    NOW,
    7,
  )[0];
  assert.equal(item.kind, "TRIAL");
  assert.equal(item.heat, "ACTIF");
  assert.equal(item.clicks?.CALL, 2);
  assert.equal(item.detail, "Essai : J-3 · 12 visites · 2 appels, 1 itinéraire");
  assert.equal(heatOf(trial({ optedOut: true })), null);
});

test("tri : BRULANT > CHAUD > SILENCIEUX > TIEDE > ACTIF, puis visite la plus récente", () => {
  const v = ago(2 * H);
  const list = buildRadar(
    [
      trial({ businessId: "actif", visits: [{ day: day(v), visits: 1, lastAt: v }] }),
      prospect({ businessId: "tiede", lastVisitAgo: 30 * H }),
      trial({ businessId: "silencieux" }),
      prospect({ businessId: "chaud-vieux", lastVisitAgo: 10 * H }),
      prospect({ businessId: "chaud-recent", lastVisitAgo: 3 * H }),
      prospect({ businessId: "brulant", lastVisitAgo: 20 * MIN }),
    ],
    NOW,
    7,
  );
  assert.deepEqual(list.map((i) => i.businessId), ["brulant", "chaud-recent", "chaud-vieux", "silencieux", "tiede", "actif"]);
});

test("essai silencieux rappelé il y a moins de 3 j : sort du radar ; rappelé il y a 4 j : revient", () => {
  assert.equal(heatOf(trial({ statusChangedAt: ago(5 * D), lastContact: ago(1 * D) })), null);
  assert.equal(heatOf(trial({ statusChangedAt: ago(5 * D), lastContact: ago(4 * D) })), "SILENCIEUX");
});

// Empreinte factice (64 hexadécimaux) : la base ne contient plus de valeurs en clair (migration 020).
const fake = (kind: DncKind, value: string) => createHash("sha256").update(`${kind}:${value}`).digest("hex");

test("opposition : SIREN, SIRET, fiche Google, téléphone (clé 9 chiffres)", async () => {
  const { optOutMatcher } = await import("./radar.ts");
  const m = optOutMatcher(
    [{ siren: fake("siren", "123456789") }, { siret: fake("siret", "98765432100011") }, { place_id: fake("place_id", "ChIJabc") }, { phone: fake("phone", "612345678") }],
    await prepareDncDigests(
      async (a) => ({ data: a.p_kinds.map((k, i) => ({ kind: k, value: a.p_values[i], digest: fake(k as DncKind, a.p_values[i]) })), error: null }),
      [
        { phone: "+33612345678", siret: "12345678900027", placeId: "ChIJabc" },
        { phone: "+33699999999", siret: "98765432100011", placeId: null },
        { phone: null, siret: "98765432100029", placeId: null },
      ],
    ),
  );
  const none = { phone: null, siret: null, placeId: null };
  assert.equal(m({ ...none, siret: "12345678900027" }), true); // autre établissement du même SIREN
  assert.equal(m({ ...none, siret: "98765432100011" }), true);
  assert.equal(m({ ...none, siret: "98765432100029" }), false);
  assert.equal(m({ ...none, placeId: "ChIJabc" }), true);
  assert.equal(m({ ...none, phone: "+33612345678" }), true);
  assert.equal(m({ ...none, phone: "+33699999999" }), false);
  assert.equal(m(none), false);
});

test("jour de l'envoi : une seule visite comptée (essais du fondateur mêlés)", () => {
  const sent = ago(3 * H);
  const r = buildRadar([prospect({ firstSent: sent, visits: [{ day: day(sent), visits: 6, lastAt: ago(1 * H) }] })], NOW, 7)[0];
  assert.equal(r?.visits, 1);
});

test("essai terminé : laissé à l'action « Essai terminé »", () => {
  assert.equal(heatOf(trial({ statusChangedAt: ago(8 * D) })), null);
});
