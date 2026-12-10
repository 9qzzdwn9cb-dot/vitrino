import assert from "node:assert/strict";
import { test } from "node:test";

import {
  blushOf,
  hoursRows,
  hoursSentence,
  mixHex,
  nameScale,
  nuancierIndex,
  pickFeaturedQuote,
  pickServiceIcon,
  ratingFr,
  shortestReview,
  splitName,
  statusParts,
} from "./compositions.ts";
import { parseHours } from "./opening-hours.ts";
import { parseSiteConfig } from "./site-config.ts";

test("splitName : dernier mot en accent à partir de deux mots", () => {
  assert.deepEqual(splitName("AS Coiffure"), { top: "AS", accent: "Coiffure" });
  assert.deepEqual(splitName("Salon de Marie Dupont"), { top: "Salon de Marie", accent: "Dupont" });
  assert.deepEqual(splitName("  Coiffure  "), { top: "Coiffure", accent: null });
});

test("nameScale : 1 jusqu'à 8 caractères, puis réduit sans passer sous 0,35", () => {
  assert.equal(nameScale(splitName("AS Coiffure")), 1);
  assert.equal(nameScale(splitName("Salon Coiffure")), 1);
  assert.equal(nameScale(splitName("Atelier Coiffure-Studio")), 0.53);
  assert.equal(nameScale(splitName("Coiffure Extraordinairement-Longue-Enseigne")), 0.35);
});

test("pickServiceIcon : mots-clés insensibles aux accents et à la casse", () => {
  assert.equal(pickServiceIcon("Coupe et coiffage"), "scissors");
  assert.equal(pickServiceIcon("BRUSHING"), "scissors");
  assert.equal(pickServiceIcon("Balayage et couleur"), "brush");
  assert.equal(pickServiceIcon("Mèches"), "brush");
  assert.equal(pickServiceIcon("Chignons et coiffures d'occasion"), "chignon");
  assert.equal(pickServiceIcon("Coiffure de mariage"), "chignon");
  assert.equal(pickServiceIcon("Soin du cuir chevelu"), "comb");
});

test("nuancierIndex : première prestation de couleur seulement", () => {
  const items = [{ name: "Coupe" }, { name: "Balayage et couleur" }, { name: "Coloration" }];
  assert.equal(nuancierIndex(items), 1);
  assert.equal(nuancierIndex([{ name: "Ombré hair" }]), 0);
  assert.equal(nuancierIndex([{ name: "Coupe" }, { name: "Nombre de places" }]), -1);
  assert.equal(nuancierIndex([]), -1);
});

test("pickFeaturedQuote : le plus court d'au plus 180 caractères, jamais tronqué", () => {
  const long = { text: "x".repeat(181) };
  const mid = { text: "y".repeat(100) };
  const short = { text: "Très bien." };
  assert.equal(pickFeaturedQuote([long, mid, short]), short);
  assert.equal(pickFeaturedQuote([long, mid]), mid);
  assert.equal(pickFeaturedQuote([long]), null);
  assert.equal(pickFeaturedQuote([{ text: "z".repeat(180) }])?.text.length, 180);
  assert.equal(shortestReview([long, mid]), mid);
  assert.equal(shortestReview([]), null);
});

test("ratingFr : virgule décimale", () => {
  assert.equal(ratingFr(4.4), "4,4");
  assert.equal(ratingFr(5), "5");
  assert.equal(ratingFr(4.46), "4,5");
});

test("hoursRows : 7 jours, fermé, plusieurs créneaux", () => {
  const parsed = parseHours(["Lun: Fermé", "Mar–Ven: 9h–12h, 14h–19h", "Sam: 8h30–18h", "Dim: Fermé"]);
  assert.ok(parsed.ok);
  const rows = hoursRows(parsed.week);
  assert.equal(rows.length, 7);
  assert.deepEqual([rows[0].day, rows[0].closed, rows[0].long], ["Lundi", true, "Fermé"]);
  assert.equal(rows[1].long, "9 h – 12 h, 14 h – 19 h");
  assert.deepEqual(rows[1].short, ["9–12", "14–19"]);
  assert.equal(rows[5].long, "8 h 30 – 18 h");
  assert.deepEqual(rows[5].short, ["8h30–18"]);
  assert.equal(rows[6].initial, "D");
});

test("statusParts : ouvert, bientôt fermé, fermé", () => {
  assert.deepEqual(statusParts({ state: "open", label: "Ouvert · Ferme à 19h00" }), {
    strong: "Ouvert maintenant",
    rest: "jusqu'à 19 h",
  });
  assert.equal(statusParts({ state: "open", label: "Ouvert · Ferme à 18h30" }).rest, "jusqu'à 18 h 30");
  assert.deepEqual(statusParts({ state: "closing-soon", label: "Ferme bientôt · 19h00" }), { strong: "Ferme bientôt", rest: "à 19 h" });
  assert.deepEqual(statusParts({ state: "closed", label: "Fermé · Ouvre demain à 9h00" }), { strong: "Fermé", rest: "Ouvre demain à 9 h" });
});

test("blushOf : 10 % d'accent, 90 % de blanc", () => {
  assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(blushOf("#632931"), "#efeaea");
});

const base = {
  theme: { primaryColor: "#632931", secondaryColor: "#EDF0F3", fontStyle: "modern" },
  hero: { headline: "AS Coiffure", subheadline: "Coiffeur", ctaText: "Appeler", ctaLink: "tel:+33320000000", heroImage: "https://x.supabase.co/a.webp" },
  socialProof: { rating: 4.4, reviewCount: 116, featuredReviews: [] },
  servicesOrMenu: [{ name: "Coupe" }],
  gallery: [],
  practicalInfo: { hours: ["Lun–Dim: 9h–19h"], address: "1 rue A, Lille", googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=1" },
  legal: { companyName: "AS", siret: "12345678901234", address: "1 rue A", contact: "+33320000000" },
};

test("site_config : composition et highlights acceptés avec archetype", () => {
  const config = parseSiteConfig(
    { ...base, archetype: "editorial-chic", composition: "salon-quartier", highlights: ["à l'écoute", "prix très attractifs"] },
    "t",
  );
  assert.equal(config?.composition, "salon-quartier");
  assert.deepEqual(config?.highlights, ["à l'écoute", "prix très attractifs"]);
});

test("site_config : composition sans archetype ou highlights invalides ne font pas perdre le site", () => {
  const noArchetype = parseSiteConfig({ ...base, composition: "salon-nuancier" }, "t");
  assert.ok(noArchetype);
  assert.equal(noArchetype.composition, undefined);
  const bad = parseSiteConfig(
    { ...base, archetype: "editorial-chic", composition: "salon-nuancier", highlights: ["un", "deux mots trop courts mais six mots ici"] },
    "t",
  );
  assert.equal(bad?.composition, "salon-nuancier");
  assert.equal(bad?.highlights, undefined);
});

const NB = " ";

function sentenceOf(lines: string[]) {
  const parsed = parseHours(lines);
  assert.equal(parsed.ok, true);
  return parsed.ok ? hoursSentence(parsed.week) : null;
}

const CLOSED = (...days: string[]) => days.map((day) => `${day}: Fermé`);

test("hoursSentence : suite de jours, fermé les autres (boulangerie)", () => {
  const result = sentenceOf([
    "Lundi: Fermé",
    "Mardi: 08:00–19:30",
    "Mercredi: 08:00–19:30",
    "Jeudi: 08:00–19:30",
    "Vendredi: 08:00–19:30",
    "Samedi: 08:00–19:30",
    "Dimanche: Fermé",
  ]);
  assert.deepEqual(result, {
    lead: "Du mardi au samedi",
    hours: `8${NB}h – 19${NB}h${NB}30`,
    closed: "Fermé le dimanche et le lundi.",
    text: `Du mardi au samedi, 8${NB}h – 19${NB}h${NB}30`,
  });
});

test("hoursSentence : un seul jour, tous les jours, deux jours", () => {
  const one = sentenceOf([...CLOSED("Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi"), "Samedi: 9:00–12:00", "Dimanche: Fermé"]);
  assert.equal(one?.lead, "Le samedi");
  assert.equal(one?.closed, "Fermé le dimanche, le lundi, le mardi, le mercredi, le jeudi et le vendredi.");
  const all = sentenceOf(["Lundi–Dimanche: 7:00–20:00"]);
  assert.equal(all?.lead, "Tous les jours");
  assert.equal(all?.closed, null);
  const two = sentenceOf([...CLOSED("Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi"), "Samedi: 9:00–12:00", "Dimanche: 9:00–12:00"]);
  assert.equal(two?.lead, "Le samedi et le dimanche");
});

test("hoursSentence : deux plages identiques chaque jour", () => {
  const result = sentenceOf(["Lundi–Samedi: 9:00–12:00, 14:00–19:00", "Dimanche: Fermé"]);
  assert.equal(result?.lead, "Du lundi au samedi");
  assert.equal(result?.hours, `9${NB}h – 12${NB}h et 14${NB}h – 19${NB}h`);
  assert.equal(result?.closed, "Fermé le dimanche.");
});

test("hoursSentence : cas irréguliers → null", () => {
  assert.equal(sentenceOf(["Lundi–Vendredi: 9:00–18:00", "Samedi: 9:00–12:00", "Dimanche: Fermé"]), null);
  assert.equal(sentenceOf(["Lundi: 9:00–18:00", "Mardi: Fermé", "Mercredi: 9:00–18:00", ...CLOSED("Jeudi", "Vendredi", "Samedi", "Dimanche")]), null);
  assert.equal(sentenceOf(["Lundi–Dimanche: Fermé"]), null);
  assert.equal(hoursSentence([]), null);
  // Ouvert un dimanche et un lundi (jours séparés dans la semaine) : repli.
  assert.equal(sentenceOf(["Lundi: 9:00–12:00", ...CLOSED("Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"), "Dimanche: 9:00–12:00"]), null);
});
