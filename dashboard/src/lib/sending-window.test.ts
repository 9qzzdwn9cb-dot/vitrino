import assert from "node:assert/strict";
import { test } from "node:test";
import { formatNextWindow, isFrenchPublicHoliday, isSendingWindow, nextSendingWindow, nextWindowLabel } from "./sending-window.ts";

const at = (iso: string) => new Date(iso);

test("jours fériés français", () => {
  assert.ok(isFrenchPublicHoliday(2026, 7, 14));
  assert.ok(isFrenchPublicHoliday(2026, 4, 6)); // lundi de Pâques
  assert.ok(isFrenchPublicHoliday(2027, 3, 29));
  assert.ok(isFrenchPublicHoliday(2026, 5, 14)); // Ascension
  assert.ok(isFrenchPublicHoliday(2026, 5, 25)); // lundi de Pentecôte
  assert.ok(!isFrenchPublicHoliday(2026, 4, 5)); // dimanche de Pâques : pas listé
  assert.ok(!isFrenchPublicHoliday(2026, 7, 15));
});

test("bornes horaires (hiver, lundi 12 janvier 2026, UTC+1)", () => {
  assert.equal(isSendingWindow(at("2026-01-12T07:59:00Z")), false); // 8h59
  assert.equal(isSendingWindow(at("2026-01-12T08:00:00Z")), true); // 9h00
  assert.equal(isSendingWindow(at("2026-01-12T17:59:00Z")), true); // 18h59
  assert.equal(isSendingWindow(at("2026-01-12T18:00:00Z")), false); // 19h00
});

test("week-end et jours fériés exclus", () => {
  assert.equal(isSendingWindow(at("2026-01-17T10:00:00Z")), false); // samedi
  assert.equal(isSendingWindow(at("2026-01-18T10:00:00Z")), false); // dimanche
  assert.equal(isSendingWindow(at("2026-07-14T10:00:00Z")), false); // 14 juillet
  assert.equal(isSendingWindow(at("2026-04-06T10:00:00Z")), false); // lundi de Pâques
});

test("prochain créneau", () => {
  // Lundi 13 juillet 2026 19h30 Paris -> mercredi 15 juillet 9h (14 juillet férié).
  assert.equal(nextSendingWindow(at("2026-07-13T17:30:00Z")).toISOString(), "2026-07-15T07:00:00.000Z");
  // Vendredi 16 janvier 19h -> lundi 19 janvier 9h.
  assert.equal(nextSendingWindow(at("2026-01-16T18:00:00Z")).toISOString(), "2026-01-19T08:00:00.000Z");
  // Vendredi 3 avril 19h -> mardi 7 avril (lundi de Pâques).
  assert.equal(nextSendingWindow(at("2026-04-03T17:00:00Z")).toISOString(), "2026-04-07T07:00:00.000Z");
  // Avant 9h un jour ouvré -> aujourd'hui.
  assert.equal(nextSendingWindow(at("2026-01-12T07:00:00Z")).toISOString(), "2026-01-12T08:00:00.000Z");
});

test("changement d'heure", () => {
  // Passage à l'heure d'été : dimanche 29 mars 2026.
  assert.equal(nextSendingWindow(at("2026-03-28T12:00:00Z")).toISOString(), "2026-03-30T07:00:00.000Z");
  assert.equal(isSendingWindow(at("2026-03-30T06:59:00Z")), false);
  assert.equal(isSendingWindow(at("2026-03-30T07:00:00Z")), true);
  // Retour à l'heure d'hiver : dimanche 25 octobre 2026.
  assert.equal(nextSendingWindow(at("2026-10-24T12:00:00Z")).toISOString(), "2026-10-26T08:00:00.000Z");
  assert.equal(isSendingWindow(at("2026-10-26T07:59:00Z")), false);
  assert.equal(isSendingWindow(at("2026-10-26T08:00:00Z")), true);
});

test("texte avec un second fuseau", () => {
  const winterNow = at("2026-01-16T18:00:00Z"); // vendredi 19h
  assert.equal(formatNextWindow(nextSendingWindow(winterNow), winterNow), "Envoi possible lundi à 9h00 (Paris), soit 17h00 à Tokyo");
  const summerNow = at("2026-06-19T17:00:00Z");
  assert.equal(formatNextWindow(nextSendingWindow(summerNow), summerNow), "Envoi possible lundi à 9h00 (Paris), soit 16h00 à Tokyo");
  const mondayNight = at("2026-01-12T18:30:00Z");
  assert.equal(formatNextWindow(nextSendingWindow(mondayNight), mondayNight), "Envoi possible demain à 9h00 (Paris), soit 17h00 à Tokyo");
  const early = at("2026-01-12T06:00:00Z");
  assert.equal(formatNextWindow(nextSendingWindow(early), early), "Envoi possible aujourd'hui à 9h00 (Paris), soit 17h00 à Tokyo");
});

test("nextWindowLabel : null dans la fenêtre", () => {
  assert.equal(nextWindowLabel(at("2026-01-12T10:00:00Z")), null);
  assert.ok(nextWindowLabel(at("2026-01-17T10:00:00Z"))?.startsWith("Envoi possible lundi"));
});
