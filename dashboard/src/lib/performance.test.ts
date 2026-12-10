import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSends,
  median,
  siteHealth,
  slotOf,
  summarize,
  type BusinessInfo,
  type HealthBusiness,
  type MessageRow,
  type Send,
} from "./performance.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const SENT = "2026-11-10T10:00:00Z";
const biz: BusinessInfo[] = [{ id: "b1", niche: " Boulangerie ", city: "Lyon" }];
const task = (id = "b1", angle: string | null = "local") => ({ businessId: id, angle, channel: "SMS" });
const out = (id = "b1", at = SENT): MessageRow => ({ businessId: id, direction: "OUTBOUND", channel: "SMS", content: "Bonjour", createdAt: at });
const inb = (content: string, at: string, id = "b1"): MessageRow => ({ businessId: id, direction: "INBOUND", channel: "SMS", content, createdAt: at });
const one = (messages: MessageRow[], trials: { businessId: string; changedAt: string }[] = [], tasks = [task()]) =>
  buildSends({ tasks, messages, trials, businesses: biz }, NOW)[0];

test("réponse dans la fenêtre de 14 jours, borne incluse", () => {
  const edge = new Date(Date.parse(SENT) + 14 * 86_400_000).toISOString();
  assert.equal(one([out(), inb("Oui merci", edge)]).replied, true);
  const after = new Date(Date.parse(SENT) + 14 * 86_400_000 + 1000).toISOString();
  assert.equal(one([out(), inb("Oui merci", after)]).replied, false);
});

test("STOP séparé de la réponse ; répondre puis STOP compte les deux", () => {
  const stop = one([out(), inb("STOP", "2026-11-10T11:00:00Z")]);
  assert.equal(stop.stopped, true);
  assert.equal(stop.replied, false);
  assert.equal(stop.replyHours, null);
  const both = one([out(), inb("Intéressant", "2026-11-10T12:00:00Z"), inb("stop", "2026-11-11T12:00:00Z")]);
  assert.equal(both.stopped, true);
  assert.equal(both.replied, true);
  assert.equal(both.replyHours, 2);
});

test("réponse antérieure à l'envoi ignorée", () => {
  const s = one([inb("Bonjour", "2026-11-09T10:00:00Z"), out()]);
  assert.equal(s.replied, false);
});

test("sans message OUTBOUND SMS : ignoré", () => {
  assert.equal(buildSends({ tasks: [task()], messages: [inb("ok", SENT)], trials: [], businesses: biz }, NOW).length, 0);
  const email: MessageRow = { ...out(), channel: "EMAIL" };
  assert.equal(buildSends({ tasks: [task()], messages: [email], trials: [], businesses: biz }, NOW).length, 0);
});

test("envoi récent sans réponse : en attente ; avec réponse : décidé", () => {
  const recent = "2026-11-25T10:00:00Z";
  assert.equal(one([out("b1", recent)]).pending, true);
  assert.equal(one([out("b1", recent), inb("Oui", "2026-11-26T10:00:00Z")]).pending, false);
  assert.equal(one([out()]).pending, false);
});

test("essai : seulement après l'envoi", () => {
  assert.equal(one([out()], [{ businessId: "b1", changedAt: "2026-11-01T00:00:00Z" }]).trial, false);
  assert.equal(one([out()], [{ businessId: "b1", changedAt: "2026-11-30T00:00:00Z" }]).trial, true);
});

test("angle absent, niche normalisée, ville absente", () => {
  const s = buildSends({ tasks: [task("b1", null), task("b2", "x")], messages: [out(), out("b2")], trials: [], businesses: [...biz, { id: "b2", niche: null, city: null }] }, NOW);
  assert.equal(s[0].angle, "(inconnue)");
  assert.equal(s[0].niche, "boulangerie");
  assert.equal(s[1].city, "(inconnue)");
  assert.equal(s[1].niche, "(inconnue)");
});

test("créneaux Paris, hiver et été", () => {
  assert.equal(slotOf(new Date("2026-01-15T07:59:00Z")), "hors créneau"); // 8h59
  assert.equal(slotOf(new Date("2026-01-15T08:00:00Z")), "9h-12h"); // 9h00
  assert.equal(slotOf(new Date("2026-01-15T17:59:00Z")), "17h-19h"); // 18h59
  assert.equal(slotOf(new Date("2026-01-15T18:00:00Z")), "hors créneau"); // 19h00
  assert.equal(slotOf(new Date("2026-07-15T06:59:00Z")), "hors créneau"); // 8h59
  assert.equal(slotOf(new Date("2026-07-15T07:00:00Z")), "9h-12h"); // 9h00
  assert.equal(slotOf(new Date("2026-07-15T16:59:00Z")), "17h-19h"); // 18h59
  assert.equal(slotOf(new Date("2026-07-15T17:00:00Z")), "hors créneau"); // 19h00
  assert.equal(slotOf(new Date("2026-07-15T10:00:00Z")), "12h-14h");
  assert.equal(slotOf(new Date("2026-07-15T12:00:00Z")), "14h-17h");
});

const mk = (n: number, over: Partial<Send> = {}): Send[] =>
  Array.from({ length: n }, (_, i) => ({
    businessId: `s${i}`, sentAt: SENT, angle: "a", niche: "n", city: "c", replied: false, stopped: false, trial: false, pending: false, replyHours: null, ...over,
  }));

test("période 30 jours en jours de Paris", () => {
  // now = 1er déc. 2026 (Paris) : 30 jours = du 2 nov. au 1er déc.
  const lastIn = mk(1, { sentAt: "2026-11-01T23:30:00Z" }); // 2 nov. 0h30 Paris
  const firstOut = mk(1, { sentAt: "2026-11-01T22:30:00Z", businessId: "x" }); // 1er nov. 23h30 Paris
  const s = summarize([...lastIn, ...firstOut], NOW, "30d");
  assert.equal(s.total.sent, 1);
  assert.equal(summarize([...lastIn, ...firstOut], NOW, "90d").total.sent, 2);
  assert.equal(summarize([...lastIn, ...firstOut], NOW, "all").total.sent, 2);
});

test("seuil de 10 résultats, pending exclu du taux", () => {
  const nine = summarize(mk(9, { replied: true }), NOW, "all").total;
  assert.equal(nine.enough, false);
  const ten = summarize(mk(10, { replied: true }), NOW, "all").total;
  assert.equal(ten.enough, true);
  const mix = summarize([...mk(10, { replied: true }), ...mk(10, { pending: true, businessId: "p" })], NOW, "all").total;
  assert.equal(mix.sent, 20);
  assert.equal(mix.pending, 10);
  assert.equal(mix.decided, 10);
  assert.equal(mix.replyRate, 1);
  const none = summarize(mk(3, { pending: true }), NOW, "all").total;
  assert.equal(none.replyRate, null);
  assert.equal(none.enough, false);
});

test("médiane paire et impaire, tri par envois", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  const sends = [...mk(2, { angle: "b", replied: true, replyHours: 1 }), ...mk(3, { angle: "a", replied: true, replyHours: 4, businessId: "z" })];
  const s = summarize(sends, NOW, "all");
  assert.deepEqual(s.byAngle.map((r) => r.key), ["a", "b"]);
  assert.equal(s.total.medianReplyHours, 4);
});

test("état vide", () => {
  const s = summarize([], NOW, "90d");
  assert.equal(s.total.sent, 0);
  assert.equal(s.total.replyRate, null);
  assert.deepEqual(s.byAngle, []);
  const h = siteHealth([], [], [], NOW);
  assert.deepEqual(h, { issues: [], healthyCount: 0, checked: 0 });
});

const GOOD = {
  hero: { heroImage: "https://x.supabase.co/storage/v1/object/public/site-media/a/hero.webp" },
  servicesOrMenu: [{ price: "10 €" }],
  socialProof: { featuredReviews: [{}] },
};
const hb = (over: Partial<HealthBusiness>): HealthBusiness => ({ id: "h1", slug: "s", name: "Chez H", status: "ACTIVE", statusChangedAt: "2026-11-30T10:00:00Z", siteConfig: GOOD, ...over });

test("santé : config invalide = critique", () => {
  const h = siteHealth([hb({ siteConfig: {} })], [], [], NOW);
  assert.equal(h.issues.length, 1);
  assert.equal(h.issues[0].level, "critique");
});

test("santé : alertes preflight = à vérifier, bon site compté", () => {
  const h = siteHealth([hb({ siteConfig: { ...GOOD, servicesOrMenu: [{}] } }), hb({ id: "h2" })], [], [], NOW);
  assert.deepEqual(h.issues.map((i) => [i.level, i.text]), [["à vérifier", "Aucun tarif affiché"]]);
  assert.equal(h.healthyCount, 1);
});

test("santé : essai sans visite, 2 jours vs 3 jours", () => {
  const t2 = hb({ status: "TRIAL", statusChangedAt: "2026-11-29T10:00:00Z" });
  const t3 = hb({ id: "h3", status: "TRIAL", statusChangedAt: "2026-11-28T10:00:00Z" });
  const h = siteHealth([t2, t3], [], [], NOW);
  assert.deepEqual(h.issues.map((i) => i.businessId), ["h3"]);
  const v = siteHealth([t3], [{ businessId: "h3", day: "2026-11-29", visits: 1 }], [], NOW);
  assert.equal(v.issues.length, 0);
  const old = siteHealth([t3], [{ businessId: "h3", day: "2026-11-28", visits: 5 }], [], NOW);
  assert.equal(old.issues.length, 1);
});

test("santé : client sans clic depuis 30 jours", () => {
  const old = hb({ statusChangedAt: "2026-10-30T10:00:00Z" });
  const young = hb({ id: "h4", statusChangedAt: "2026-11-05T10:00:00Z" });
  const h = siteHealth([old, young], [], [], NOW);
  assert.deepEqual(h.issues.map((i) => [i.businessId, i.level]), [["h1", "risque"]]);
  assert.equal(siteHealth([old], [], [{ businessId: "h1", day: "2026-11-10", clicks: 1 }], NOW).issues.length, 0);
  assert.equal(siteHealth([old], [], [{ businessId: "h1", day: "2026-10-30", clicks: 9 }], NOW).issues.length, 1);
});

test("santé : statuts hors champ ignorés, tri critique d'abord", () => {
  const h = siteHealth(
    [hb({ id: "g", status: "GENERATED", siteConfig: {} }), hb({ id: "c", status: "CHURNED", siteConfig: {} }), hb({ id: "r", statusChangedAt: "2026-10-01T00:00:00Z", name: "A" }), hb({ id: "k", siteConfig: {}, name: "Z" })],
    [],
    [],
    NOW,
  );
  assert.equal(h.checked, 2);
  assert.deepEqual(h.issues.map((i) => i.level), ["critique", "risque"]);
});

test("villes regroupées malgré la casse et les espaces ; libellé propre", () => {
  const b: BusinessInfo[] = [
    { id: "a", niche: "fleuriste", city: "lyon" },
    { id: "b", niche: "fleuriste", city: " LYON " },
    { id: "c", niche: "fleuriste", city: "saint-étienne" },
  ];
  const sends = buildSends({ tasks: ["a", "b", "c"].map((id) => task(id)), messages: ["a", "b", "c"].map((id) => out(id)), trials: [], businesses: b }, NOW);
  const cities = summarize(sends, NOW, "all").byCity.map((r) => [r.key, r.sent]);
  assert.deepEqual(cities, [["Lyon", 2], ["Saint-Étienne", 1]]);
});

test("tâche d'envoi sur un autre canal que le SMS : ignorée", () => {
  const sends = buildSends({ tasks: [{ businessId: "b1", angle: "x", channel: "WHATSAPP" }], messages: [out()], trials: [], businesses: biz }, NOW);
  assert.equal(sends.length, 0);
});
