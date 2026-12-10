import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  extractDemoFacts,
  FAMILY_WORDS,
  MAX_REPLY_LENGTH,
  nicheFamily,
  NO_FACTS,
  objectionReplies,
  type ObjectionInput,
} from "./objections.ts";

const base: ObjectionInput = {
  niche: "Boulangerie",
  oldWebsiteUrl: null,
  auditScore: null,
  rating: null,
  reviewCount: null,
  facts: NO_FACTS,
};

const find = (input: ObjectionInput, id: string) => objectionReplies(input).find((r) => r.id === id);

const BANNED = [
  "boostez", "révolutionn", "n'attendez plus", "clé en main", "clé en mains", "à la pointe", "sur-mesure",
  "24h/24", "export", "optimis", "booster", "dynamis", "incontournable", "digital",
];
const EMOJI = /\p{Extended_Pictographic}/u;

test("ordre et présence : sans ancien site, 6 objections sans « J'ai déjà un site »", () => {
  const ids = objectionReplies(base).map((r) => r.id);
  assert.deepEqual(ids, ["reseaux", "agence", "prix", "temps", "besoin", "reflechir"]);
});

test("avec ancien site : 7 objections, « J'ai déjà un site » en 2e position", () => {
  const replies = objectionReplies({ ...base, oldWebsiteUrl: "https://exemple.fr" });
  assert.deepEqual(replies.map((r) => r.id), ["reseaux", "site-existant", "agence", "prix", "temps", "besoin", "reflechir"]);
  assert.equal(replies[1].objection, "J'ai déjà un site");
});

test("score du site : 49 cité, 50 et null non cités", () => {
  const site = { ...base, oldWebsiteUrl: "https://exemple.fr" };
  assert.match(find({ ...site, auditScore: 49 }, "site-existant")!.reply, /49\/100 sur mobile selon l'outil de mesure de Google \(PageSpeed\)/);
  assert.doesNotMatch(find({ ...site, auditScore: 50 }, "site-existant")!.reply, /\/100/);
  assert.doesNotMatch(find({ ...site, auditScore: null }, "site-existant")!.reply, /\/100/);
});

test("site correct : seuls les faits présents de la démo sont cités", () => {
  const site = { ...base, oldWebsiteUrl: "https://exemple.fr", auditScore: 80 };
  const none = find(site, "site-existant")!.reply;
  assert.doesNotMatch(none, /bouton Appeler|réservation|avis/);
  const some = find({ ...site, facts: { ...NO_FACTS, hasCallButton: true, hasReviews: true } }, "site-existant")!.reply;
  assert.match(some, /un bouton Appeler et vos avis affichés/);
  assert.doesNotMatch(some, /réservation/);
  const booking = find({ ...site, facts: { ...NO_FACTS, hasPartnerBooking: true } }, "site-existant")!.reply;
  assert.match(booking, /réservation en ligne/);
});

test("avis Google : 4,4 non cité, 4,5 cité ; 19 avis non cités, 20 cités", () => {
  const at = (rating: number, reviewCount: number) => find({ ...base, rating, reviewCount }, "besoin")!.reply;
  assert.doesNotMatch(at(4.4, 85), /avis Google/);
  assert.match(at(4.5, 85), /Vos 85 avis Google à 4,5\/5/);
  assert.doesNotMatch(at(4.9, 19), /avis Google/);
  assert.match(at(4.9, 20), /Vos 20 avis Google à 4,9\/5/);
  assert.doesNotMatch(find({ ...base, rating: null, reviewCount: null }, "besoin")!.reply, /avis Google/);
  assert.match(at(5, 30), /à 5\/5/);
});

test("vos patients pour un ostéopathe, vos clients sinon", () => {
  const osteo = objectionReplies({ ...base, niche: "Ostéopathe" });
  assert.match(osteo.find((r) => r.id === "reseaux")!.reply, /Vos patients y trouvent/);
  assert.match(osteo.find((r) => r.id === "besoin")!.reply, /vos patients/);
  assert.match(objectionReplies(base).find((r) => r.id === "reseaux")!.reply, /Vos clients y trouvent/);
});

test("aucun prix, lien, signature, chiffre étranger aux données, cliché ni dépassement de longueur", () => {
  const niches = ["Boulangerie", "Ostéopathe", "Coiffeur", "Plombier", "Restaurant", "Librairie"];
  for (const niche of niches) {
    for (const auditScore of [null, 30, 80]) {
      const input: ObjectionInput = {
        niche,
        oldWebsiteUrl: "https://exemple.fr",
        auditScore,
        rating: 4.7,
        reviewCount: 85,
        facts: { hasCallButton: true, hasPartnerBooking: true, hasHours: true, hasReviews: true },
      };
      const allowed = new Set(["4", "7", "5", "85", "100", ...(auditScore === null ? [] : [String(auditScore)])]);
      for (const { reply, id } of objectionReplies(input)) {
        const where = `${niche}/${auditScore}/${id}`;
        assert.ok(reply.length <= MAX_REPLY_LENGTH, `${where} : ${reply.length} caractères`);
        assert.doesNotMatch(reply, /€|\beuros?\b|https?:|www\.|\.fr|\.com/i, where);
        assert.doesNotMatch(reply, EMOJI, where);
        assert.doesNotMatch(reply, /vitro/i, where);
        const lower = reply.toLowerCase();
        for (const word of BANNED) assert.ok(!lower.includes(word), `${where} contient « ${word} »`);
        for (const n of reply.match(/\d+/g) ?? []) assert.ok(allowed.has(n), `${where} : chiffre ${n} hors données`);
      }
    }
  }
});

test("sans donnée de note : aucun chiffre dans les réponses sans ancien site", () => {
  for (const { reply, id } of objectionReplies(base)) assert.doesNotMatch(reply, /\d/, id);
});

test("classements de niches", () => {
  assert.equal(nicheFamily("Boulangerie pâtisserie"), "BOUCHE");
  assert.equal(nicheFamily("Barbier"), "BEAUTE");
  assert.equal(nicheFamily("Plombiers chauffagistes"), "ARTISAN");
  assert.equal(nicheFamily("Librairie"), "DEFAULT");
  assert.equal(nicheFamily("Ostéopathe"), "PRATICIEN");
  assert.equal(nicheFamily("Bar à vins"), "RESTAURANT");
  assert.equal(nicheFamily("Salon de thé"), "RESTAURANT");
  assert.equal(nicheFamily(""), "DEFAULT");
});

test("extraction des faits du site_config, tolérante", () => {
  assert.deepEqual(extractDemoFacts(null), NO_FACTS);
  assert.deepEqual(extractDemoFacts("x"), NO_FACTS);
  assert.deepEqual(extractDemoFacts({ hero: 3, practicalInfo: [], socialProof: "a" }), NO_FACTS);
  const facts = extractDemoFacts({
    hero: { ctaLink: "tel:+33612345678" },
    practicalInfo: { hours: ["Lun : 9h-12h"] },
    socialProof: { featuredReviews: [{ author: "A", text: "B" }] },
  });
  assert.deepEqual(facts, { hasCallButton: true, hasPartnerBooking: false, hasHours: true, hasReviews: true });
  assert.equal(extractDemoFacts({ hero: { ctaLink: "https://www.planity.com/salon" } }).hasPartnerBooking, true);
  assert.equal(extractDemoFacts({ hero: { ctaLink: "https://evil-planity.com/x" } }).hasPartnerBooking, false);
  assert.equal(extractDemoFacts({ hero: { ctaLink: "https://exemple.fr" } }).hasPartnerBooking, false);
  assert.equal(extractDemoFacts({ practicalInfo: { hours: ["  "] }, socialProof: { featuredReviews: [] } }).hasHours, false);
});

test("synchronisation : FAMILY_WORDS identique à _FAMILY_WORDS de backend/agents/outreach.py", () => {
  const url = new URL("../../../backend/agents/outreach.py", import.meta.url);
  const source = readFileSync(url, "utf8"); // fichier introuvable = exception = échec (pas de skip)
  const block = /_FAMILY_WORDS[^=]*=\s*\{([\s\S]*?)\n\}/.exec(source);
  assert.ok(block, "_FAMILY_WORDS introuvable dans outreach.py");
  const parsed: [string, string[]][] = [];
  const entry = /Family\.([A-Z_]+):\s*\(([\s\S]*?)\)/g;
  for (let m = entry.exec(block[1]); m; m = entry.exec(block[1])) {
    parsed.push([m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((w) => w[1])]);
  }
  assert.ok(parsed.length > 0, "aucune famille extraite");
  assert.deepEqual(parsed, Object.entries(FAMILY_WORDS).map(([k, v]) => [k, [...v]]));
});

test("« lentement » seulement sous 35 ; entre 35 et 49, formulation plus mesurée", () => {
  const reply = (score: number) =>
    objectionReplies({ ...base, oldWebsiteUrl: "https://exemple.fr", auditScore: score }).find((r) => r.id === "site-existant")?.reply ?? "";
  assert.match(reply(34), /34\/100.*lentement/);
  assert.doesNotMatch(reply(35), /lentement/);
  assert.match(reply(35), /35\/100.*en dessous de ce qu'on attend/);
  assert.match(reply(49), /49\/100/);
});

test("aucune affirmation de démo « en ligne » ni de généralité sur les agences", () => {
  const all = objectionReplies({ ...base, oldWebsiteUrl: "https://exemple.fr" }).map((r) => r.reply).join(" ");
  assert.doesNotMatch(all, /reste en ligne|Beaucoup de commerçants/);
});
