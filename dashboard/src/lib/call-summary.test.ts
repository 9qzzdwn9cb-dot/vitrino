import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildInitialForm,
  callSummaryResponseSchema,
  type CallSummaryResponse,
  costLabel,
  droppedFactsLabel,
  followUpDateError,
  followUpDueAt,
  mentionsOptOut,
  notesValid,
  parseCallSummary,
  saveReport,
  savedMessage,
} from "./call-summary.ts";

const valid: CallSummaryResponse = {
  summary: "Il ferme le lundi.",
  facts: [{ category: "HORAIRES", fact: "Ferme le lundi", quote: "on ferme le lundi" }],
  follow_up: { due_date: "2026-12-07", note: "Rappeler pour le devis", quote: "rappelez-moi lundi prochain" },
  dropped: { facts: 0, follow_up: false, summary: false },
  cost_usd: 0.0012,
};

// 2026-12-01 est un mardi.
const NOW = new Date("2026-12-01T10:00:00Z");

test("réponse valide", () => {
  assert.ok(parseCallSummary(valid));
  assert.equal(callSummaryResponseSchema.safeParse(valid).success, true);
});

test("réponse invalide : catégorie inconnue, champ manquant, date mal formée", () => {
  assert.equal(parseCallSummary({ ...valid, facts: [{ category: "AUTRE", fact: "x", quote: "y" }] }), null);
  assert.equal(parseCallSummary({ summary: null }), null);
  assert.equal(parseCallSummary({ ...valid, follow_up: { ...valid.follow_up, due_date: "07/12/2026" } }), null);
  assert.equal(parseCallSummary(null), null);
});

test("summary null : journal vide et décoché, mention si écarté", () => {
  const form = buildInitialForm({ ...valid, summary: null, dropped: { facts: 0, follow_up: false, summary: true } });
  assert.equal(form.journal.checked, false);
  assert.equal(form.journal.text, "");
  assert.equal(form.journalNote, "Résumé écarté : chiffres absents des notes");
  assert.equal(buildInitialForm({ ...valid, summary: null }).journalNote, null);
});

test("follow_up null : aucune relance, mention si écartée", () => {
  const form = buildInitialForm({ ...valid, follow_up: null, dropped: { facts: 2, follow_up: true, summary: false } });
  assert.equal(form.followUp, null);
  assert.equal(form.followUpNote, "Relance écartée : date ou citation invalide");
  assert.equal(form.droppedFactsNote, "2 faits écartés : absents des notes ou déjà en mémoire");
});

test("valeurs initiales : tout est coché", () => {
  const form = buildInitialForm(valid);
  assert.equal(form.journal.checked, true);
  assert.deepEqual(form.facts.map((f) => [f.checked, f.category, f.text]), [[true, "HORAIRES", "Ferme le lundi"]]);
  assert.equal(form.followUp?.checked, true);
  assert.equal(form.followUp?.date, "2026-12-07");
});

test("bornes de la date de relance", () => {
  assert.ok(followUpDateError("2026-12-01", NOW), "aujourd'hui refusé");
  assert.equal(followUpDateError("2026-12-02", NOW), null, "demain (mercredi) accepté");
  assert.equal(followUpDateError("2027-03-01", NOW), null, "J+90 (lundi) accepté");
  assert.ok(followUpDateError("2027-03-02", NOW), "J+91 refusé");
  assert.ok(followUpDateError("2026-11-30", NOW), "passé refusé");
});

test("week-end refusé, jour ouvré accepté", () => {
  assert.ok(followUpDateError("2026-12-05", NOW), "samedi");
  assert.ok(followUpDateError("2026-12-06", NOW), "dimanche");
  assert.equal(followUpDateError("2026-12-07", NOW), null, "lundi");
  assert.ok(followUpDateError("2026-02-30", NOW), "date impossible");
  assert.ok(followUpDateError("pas une date", NOW));
});

test("le jour de Paris décide, pas l'UTC", () => {
  // 23 h 30 UTC le 1er décembre = 0 h 30 le 2 décembre à Paris : demain est le 3.
  const late = new Date("2026-12-01T23:30:00Z");
  assert.ok(followUpDateError("2026-12-02", late));
  assert.equal(followUpDateError("2026-12-03", late), null);
});

test("échéance : 9 h de Paris (heure d'hiver puis d'été)", () => {
  assert.equal(followUpDueAt("2026-12-07"), "2026-12-07T08:00:00.000Z");
  assert.equal(followUpDueAt("2026-07-06"), "2026-07-06T07:00:00.000Z");
  assert.equal(followUpDueAt("2026-13-01"), null);
});

test("pluriels et messages", () => {
  assert.equal(droppedFactsLabel(0), null);
  assert.equal(droppedFactsLabel(1), "1 fait écarté : absent des notes ou déjà en mémoire");
  assert.equal(savedMessage({ journal: true, facts: 1, followUp: true }), "Enregistré : journal, 1 fait, relance");
  assert.equal(savedMessage({ journal: true, facts: 3, followUp: false }), "Enregistré : journal, 3 faits");
  assert.equal(savedMessage({ journal: false, facts: 0, followUp: false }), "Rien n'a été enregistré");
});

test("enregistrement partiel : écrit et échoué", () => {
  const ok = saveReport({ journal: "ok", facts: ["ok"], followUp: "skipped" });
  assert.deepEqual(ok, { ok: true, message: "Enregistré : journal, 1 fait" });
  const partial = saveReport({ journal: "ok", facts: ["ok", "failed"], followUp: "failed" });
  assert.equal(partial.ok, false);
  assert.match(partial.message, /^Enregistré : journal, 1 fait\. Échec : 1 fait, relance/);
  assert.match(saveReport({ journal: "failed", facts: [], followUp: "skipped" }).message, /^Échec : journal/);
});

test("coût", () => {
  assert.equal(costLabel(0.0012), "≈ 0,1 ct");
  assert.equal(costLabel(0.0345), "≈ 3,5 ct");
  assert.equal(costLabel(0.2), "≈ 20 ct");
  assert.equal(costLabel(0.00001), "< 0,1 ct");
  assert.equal(costLabel(0), "≈ 0 ct");
  assert.equal(costLabel(1.5), "≈ 1,50 $");
});

test("notes : 20 à 4000 caractères après trim", () => {
  assert.equal(notesValid("court"), false);
  assert.equal(notesValid(`   ${"a".repeat(19)}   `), false);
  assert.equal(notesValid("a".repeat(20)), true);
  assert.equal(notesValid("a".repeat(4000)), true);
  assert.equal(notesValid("a".repeat(4001)), false);
});

test("détection d'opposition dans les notes", () => {
  assert.equal(mentionsOptOut("Il m'a dit stop, il ne veut plus être contacté"), true);
  assert.equal(mentionsOptOut("Pas intéressé pour le moment"), true);
  assert.equal(mentionsOptOut("Merci de ne plus me contacter"), true);
  assert.equal(mentionsOptOut("Il ferme le lundi et veut une photo du four"), false);
});

test("un fait INTERDIT n'est pas coché par défaut (relecture du sens obligatoire)", () => {
  const form = buildInitialForm({
    summary: "Appel.",
    facts: [
      { category: "INTERDIT", fact: "Pas de photos de l'équipe.", quote: "pas de photos de l'équipe" },
      { category: "HORAIRES", fact: "Fermé le lundi.", quote: "fermé le lundi" },
    ],
    follow_up: null,
    dropped: { facts: 0, follow_up: false, summary: false },
    cost_usd: 0.003,
  });
  assert.deepEqual(form.facts.map((f) => f.checked), [false, true]);
});
