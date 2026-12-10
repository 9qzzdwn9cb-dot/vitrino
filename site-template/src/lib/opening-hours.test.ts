import assert from "node:assert/strict";
import { test } from "node:test";

import { isFrenchPublicHoliday, openingStatus, parisNow, parseHours, type ParisNow, type Slot } from "./opening-hours.ts";

function week(lines: string[]): Slot[][] {
  const parsed = parseHours(lines);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.badLine);
  return parsed.week;
}

// 2026-11-23 est un lundi (pas férié) ; weekday 0 = lundi.
function at(weekday: number, hhmm: string, date: Pick<ParisNow, "y" | "m" | "d"> = { y: 2026, m: 11, d: 23 }): ParisNow {
  const [h, m] = hhmm.split(":").map(Number);
  return { weekday, minutes: h * 60 + m, ...date };
}

const BAKERY = ["Lun : fermé", "Mar : 07h30 – 13h30, 15h30 – 19h15", "Mer–Ven : 07h30 – 13h30, 14h00 – 19h45", "Sam : 07h30 – 19h15", "Dim : 07h30 – 13h00"];

test("format boulangerie avec pause de midi", () => {
  const w = week(BAKERY);
  assert.deepEqual(w[0], []);
  assert.deepEqual(w[1], [{ start: 450, end: 810 }, { start: 930, end: 1155 }]);
  assert.equal(w[3].length, 2);
  assert.deepEqual(w[6], [{ start: 450, end: 780 }]);
});

test("format semaine simple", () => {
  const w = week(["Lun–Sam : 06h30 – 20h00", "Dim : 06h30 – 19h00"]);
  assert.deepEqual(w[5], [{ start: 390, end: 1200 }]);
  assert.deepEqual(w[6], [{ start: 390, end: 1140 }]);
});

test("jours complets, accents, casse et tiret simple", () => {
  const w = week(["Mar-Sam : 06h30 - 19h30", "DIMANCHE : 07h00 – 13h00", "lundi : Fermé"]);
  assert.deepEqual(w[0], []);
  assert.deepEqual(w[4], [{ start: 390, end: 1170 }]);
  assert.deepEqual(week(["Lun–Dim : 9h - 18h"])[2], [{ start: 540, end: 1080 }]);
});

test("plage qui boucle Dim–Lun", () => {
  const w = week(["Mar–Ven : 09h30 – 19h00", "Samedi : 09h00 – 17h00", "Dim–Lun : fermé"]);
  assert.deepEqual(w[6], []);
  assert.deepEqual(w[0], []);
  assert.deepEqual(w[5], [{ start: 540, end: 1020 }]);
});

test("lignes illisibles, jour manquant et jour en double", () => {
  assert.deepEqual(parseHours(["Sur rendez-vous"]), { ok: false, badLine: "Sur rendez-vous" });
  assert.deepEqual(parseHours(["Ouvert 24h/24"]), { ok: false, badLine: "Ouvert 24h/24" });
  assert.deepEqual(parseHours(["Lun–Sam : sur rendez-vous", "Dim : fermé"]), { ok: false, badLine: "Lun–Sam : sur rendez-vous" });
  assert.deepEqual(parseHours(["Lun–Sam : 09h00 – 18h00"]), { ok: false, badLine: "jour manquant : Dimanche" });
  const doubled = parseHours(["Lun–Dim : 09h00 – 18h00", "Mar : 10h00 – 12h00"]);
  assert.deepEqual(doubled, { ok: false, badLine: "Mar : 10h00 – 12h00" });
});

test("jours fériés", () => {
  assert.ok(isFrenchPublicHoliday(2026, 1, 1));
  assert.ok(isFrenchPublicHoliday(2026, 7, 14));
  assert.ok(isFrenchPublicHoliday(2026, 12, 25));
  assert.ok(isFrenchPublicHoliday(2027, 3, 29)); // lundi de Pâques
  assert.ok(isFrenchPublicHoliday(2027, 5, 6)); // Ascension
  assert.ok(isFrenchPublicHoliday(2027, 5, 17)); // lundi de Pentecôte
  assert.ok(isFrenchPublicHoliday(2026, 4, 6)); // lundi de Pâques 2026
  assert.ok(!isFrenchPublicHoliday(2027, 3, 28));
  assert.ok(!isFrenchPublicHoliday(2026, 11, 23));
});

test("null un jour férié ou sans aucun créneau", () => {
  const w = week(BAKERY);
  assert.equal(openingStatus(w, at(2, "10:00", { y: 2026, m: 7, d: 14 })), null);
  assert.equal(openingStatus(week(["Lun–Dim : fermé"]), at(0, "10:00")), null);
});

test("ouvert, ferme bientôt, pause de midi", () => {
  const w = week(BAKERY);
  assert.deepEqual(openingStatus(w, at(2, "10:00")), { state: "open", label: "Ouvert · Ferme à 13h30" });
  assert.deepEqual(openingStatus(w, at(2, "17:00")), { state: "open", label: "Ouvert · Ferme à 19h45" });
  assert.deepEqual(openingStatus(w, at(2, "19:15")), { state: "closing-soon", label: "Ferme bientôt · 19h45" });
  assert.deepEqual(openingStatus(w, at(2, "13:45")), { state: "closed", label: "Fermé · Ouvre à 14h00" });
});

test("ouvre demain et ouvre un autre jour", () => {
  const w = week(BAKERY);
  assert.deepEqual(openingStatus(w, at(1, "20:00")), { state: "closed", label: "Fermé · Ouvre demain à 7h30" });
  assert.deepEqual(openingStatus(w, at(1, "05:00")), { state: "closed", label: "Fermé · Ouvre à 7h30" });
  const w2 = week(["Mar–Ven : 09h30 – 19h00", "Samedi : 09h00 – 17h00", "Dim–Lun : fermé"]);
  assert.deepEqual(openingStatus(w2, at(5, "18:00")), { state: "closed", label: "Fermé · Ouvre mardi à 9h30" });
  assert.deepEqual(openingStatus(week(["Lun : fermé", "Mar : 09h00 – 12h00", "Mer–Dim : fermé"]), at(3, "10:00")), {
    state: "closed",
    label: "Fermé · Ouvre mardi à 9h00",
  });
});

test("créneau qui passe minuit", () => {
  const w = week(["Lun–Dim : 18h00 – 02h00"]);
  assert.deepEqual(openingStatus(w, at(1, "01:00")), { state: "open", label: "Ouvert · Ferme à 2h00" });
  assert.deepEqual(openingStatus(w, at(1, "23:00")), { state: "open", label: "Ouvert · Ferme à 2h00" });
  assert.deepEqual(openingStatus(w, at(1, "12:00")), { state: "closed", label: "Fermé · Ouvre à 18h00" });
});

test("créneaux contigus = continu", () => {
  const w = week(["Lun–Dim : 09h00 – 12h00, 12h00 – 18h00"]);
  assert.deepEqual(openingStatus(w, at(1, "11:50")), { state: "open", label: "Ouvert · Ferme à 18h00" });
});

test("parisNow lit l'heure de Paris", () => {
  // 2026-07-14 22:30 UTC = 15/07 00:30 à Paris (UTC+2), mercredi.
  assert.deepEqual(parisNow(new Date("2026-07-14T22:30:00Z")), { weekday: 2, minutes: 30, y: 2026, m: 7, d: 15 });
  assert.deepEqual(parisNow(new Date("2026-01-05T11:00:00Z")), { weekday: 0, minutes: 720, y: 2026, m: 1, d: 5 });
});

test("jour férié avant la réouverture : pas de pastille (ouverture incertaine)", () => {
  const w = week(["Lun–Sam : 09h00 – 19h30", "Dim : 09h00 – 13h30"]);
  // Jeudi 24/12/2026 à 20h : la prochaine ouverture serait le 25 (Noël).
  assert.equal(openingStatus(w, at(3, "20:00", { y: 2026, m: 12, d: 24 })), null);
  // Mercredi 05/05/2027 à 20h : le lendemain est l'Ascension.
  assert.equal(openingStatus(w, at(2, "20:00", { y: 2027, m: 5, d: 5 })), null);
  // La veille au matin d'un jour férié reste normale.
  assert.deepEqual(openingStatus(w, at(3, "10:00", { y: 2026, m: 12, d: 24 })), { state: "open", label: "Ouvert · Ferme à 19h30" });
  // Samedi 26/12/2026 à 1h : créneau commencé le 25 (férié) → incertain.
  assert.equal(openingStatus(week(["Lun–Dim : 18h00 – 02h00"]), at(5, "01:00", { y: 2026, m: 12, d: 26 })), null);
});
