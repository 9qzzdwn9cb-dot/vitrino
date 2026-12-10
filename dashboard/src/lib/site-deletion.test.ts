import assert from "node:assert/strict";
import { test } from "node:test";
import { exClientRetentionText, siteDeletionActionDetail, siteDeletionDue, siteDeletionInfo } from "./site-deletion.ts";

test("essai : minuit de Paris qui ouvre J+38", () => {
  // Début le 1er novembre (Paris, UTC+1) -> 9 décembre 00h00 Paris = 8 décembre 23h00 UTC.
  assert.equal(siteDeletionDue("TRIAL", "2026-11-01T10:00:00Z")?.toISOString(), "2026-12-08T23:00:00.000Z");
});

test("ancien client : minuit de Paris qui ouvre J+30", () => {
  assert.equal(siteDeletionDue("CHURNED", "2026-11-01T10:00:00Z")?.toISOString(), "2026-11-30T23:00:00.000Z");
});

test("soir UTC déjà lendemain à Paris", () => {
  // 1er novembre 23h30 UTC = 2 novembre 00h30 Paris -> J+30 = 2 décembre.
  assert.equal(siteDeletionDue("CHURNED", "2026-11-01T23:30:00Z")?.toISOString(), "2026-12-01T23:00:00.000Z");
});

test("changement d'heure de mars : offset d'été à l'arrivée", () => {
  // 20 février + 38 j = 30 mars 2026 (été, UTC+2, passage le 29 mars) -> 29 mars 22h00 UTC.
  assert.equal(siteDeletionDue("TRIAL", "2026-02-20T12:00:00Z")?.toISOString(), "2026-03-29T22:00:00.000Z");
  // départ en hiver, arrivée en été : 28 février + 30 j = 30 mars.
  assert.equal(siteDeletionDue("CHURNED", "2026-02-28T12:00:00Z")?.toISOString(), "2026-03-29T22:00:00.000Z");
});

test("changement d'heure d'octobre : offset d'hiver à l'arrivée", () => {
  // 20 septembre + 38 j = 28 octobre 2026 (hiver, UTC+1, passage le 25 octobre) -> 27 octobre 23h00 UTC.
  assert.equal(siteDeletionDue("TRIAL", "2026-09-20T12:00:00Z")?.toISOString(), "2026-10-27T23:00:00.000Z");
  // Minuit du jour du changement lui-même (25 octobre, encore UTC+2) : 24 octobre 22h00 UTC.
  assert.equal(siteDeletionDue("CHURNED", "2026-09-25T12:00:00Z")?.toISOString(), "2026-10-24T22:00:00.000Z");
});

test("autres statuts, date absente ou invalide : null", () => {
  for (const s of ["ACTIVE", "PAST_DUE", "DISCARDED", "READY_TO_SEND"]) assert.equal(siteDeletionDue(s, "2026-11-01T10:00:00Z"), null);
  assert.equal(siteDeletionDue("TRIAL", null), null);
  assert.equal(siteDeletionDue("CHURNED", undefined), null);
  assert.equal(siteDeletionDue("TRIAL", "pas une date"), null);
});

test("info et détail de l'action : fenêtre de 3 jours, puis dépassée", () => {
  const start = "2026-11-01T10:00:00Z"; // CHURNED -> échéance le 1er décembre (minuit Paris)
  const before = (now: string) => siteDeletionInfo("CHURNED", start, new Date(now))!;
  assert.equal(siteDeletionActionDetail(before("2026-11-27T10:00:00Z")), null); // 4 j
  assert.equal(siteDeletionActionDetail(before("2026-11-28T10:00:00Z")), "dans 3 j (le 1er décembre)");
  assert.equal(siteDeletionActionDetail(before("2026-11-30T20:00:00Z")), "dans 1 j (le 1er décembre)");
  assert.equal(siteDeletionActionDetail(before("2026-11-30T23:00:00Z")), "suppression en attente");
  assert.equal(siteDeletionActionDetail(before("2026-12-10T10:00:00Z")), "suppression en attente");
  assert.equal(siteDeletionInfo("ACTIVE", start, new Date()), null);
});

test("exClientRetentionText : trois périodes, rien hors CHURNED", () => {
  const ended = "2026-03-10T10:00:00Z";
  assert.equal(exClientRetentionText("ACTIVE", ended, new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(exClientRetentionText("CHURNED", null, new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(exClientRetentionText("CHURNED", "pas une date", new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(
    exClientRetentionText("CHURNED", ended, new Date("2027-01-01T00:00:00Z")),
    "Ancien client depuis le 10 mars 2026 : relance commerciale possible jusqu’au 10 mars 2029, puis archive de preuve (relances, faits mémorisés et contact supprimés). Fiche supprimée le 10 mars 2031.",
  );
  assert.equal(
    exClientRetentionText("CHURNED", ended, new Date("2029-03-10T10:00:00Z")),
    "Archive de preuve depuis le 10 mars 2029 : ne plus prospecter ce commerce. Fiche supprimée le 10 mars 2031.",
  );
  assert.equal(exClientRetentionText("CHURNED", ended, new Date("2031-03-10T10:00:00Z")), "Suppression de la fiche en attente (prochaine purge quotidienne)");
});
