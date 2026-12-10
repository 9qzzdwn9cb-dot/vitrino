"use client";

import { useState, useTransition } from "react";

import { proposeCallSummary, saveCallSummary } from "@/app/(app)/commerces/[id]/call-summary-actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { buildInitialForm, costLabel, mentionsOptOut, NOTES_MAX, NOTES_MIN, notesLength, OPT_OUT_WARNING, type SummaryCategory, type SummaryForm } from "@/lib/call-summary";

type CategoryOption = { value: string; label: string };
type Props = { businessId: string; categories: CategoryOption[]; limits: { event: number; fact: number; followUp: number } };

const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30";

/** Résumé d'appel : notes collées -> propositions modifiables -> enregistrement de la sélection seulement. */
export function CallSummaryCard({ businessId, categories, limits }: Props) {
  const [notes, setNotes] = useState("");
  const [form, setForm] = useState<SummaryForm | null>(null);
  const [cost, setCost] = useState<number | null>(null);
  const [written, setWritten] = useState<{ journal: boolean; facts: Set<string>; followUp: boolean }>({ journal: false, facts: new Set(), followUp: false });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [analysing, startAnalyse] = useTransition();
  const [saving, startSave] = useTransition();

  const length = notesLength(notes);
  const canPropose = length >= NOTES_MIN && length <= NOTES_MAX && !analysing && !saving;
  const optOut = mentionsOptOut(notes);

  function reset() {
    setNotes("");
    setForm(null);
    setCost(null);
    setWritten({ journal: false, facts: new Set(), followUp: false });
  }

  function propose() {
    setMessage(null);
    startAnalyse(async () => {
      const res = await proposeCallSummary(businessId, notes);
      if (!res.ok) return setMessage({ ok: false, text: res.message });
      setForm(buildInitialForm(res.summary));
      setCost(res.summary.cost_usd);
      setWritten({ journal: false, facts: new Set(), followUp: false });
    });
  }

  const patch = (next: Partial<SummaryForm>) => setForm((f) => (f ? { ...f, ...next } : f));

  const journalOn = !!form && form.journal.checked && !written.journal && form.journal.text.trim() !== "";
  const factsOn = form ? form.facts.filter((f) => f.checked && !written.facts.has(f.id) && f.text.trim() !== "") : [];
  const followUpOn = !!form?.followUp && form.followUp.checked && !written.followUp && form.followUp.date !== "" && form.followUp.note.trim() !== "";
  const nothing = !journalOn && factsOn.length === 0 && !followUpOn;

  function save() {
    if (!form) return;
    setMessage(null);
    const selectedFacts = factsOn;
    startSave(async () => {
      const res = await saveCallSummary(businessId, {
        journal: journalOn ? form.journal.text : null,
        facts: selectedFacts.map((f) => ({ category: f.category, fact: f.text })),
        followUp: followUpOn && form.followUp ? { date: form.followUp.date, note: form.followUp.note } : null,
      });
      setMessage({ ok: res.ok, text: res.message });
      if (res.ok) return reset();
      if (!res.parts) return; // refus avant toute écriture : rien à marquer
      const parts = res.parts;
      // Ce qui est déjà écrit est verrouillé : un nouvel essai ne le duplique pas.
      setWritten((w) => ({
        journal: w.journal || parts.journal === "ok",
        facts: new Set([...w.facts, ...selectedFacts.filter((_, i) => parts.facts[i] === "ok").map((f) => f.id)]),
        followUp: w.followUp || parts.followUp === "ok",
      }));
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Résumé d&apos;appel</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="space-y-1.5">
          <Label htmlFor="call-notes">Vos notes d&apos;appel</Label>
          <Textarea
            id="call-notes"
            value={notes}
            maxLength={NOTES_MAX}
            rows={5}
            aria-describedby="call-notes-help call-notes-count"
            disabled={analysing || saving}
            onChange={(e) => setNotes(e.target.value)}
          />
          <p id="call-notes-help" className="text-xs text-muted-foreground">
            Collez vos notes ou dictez-les avec le micro du clavier. Elles ne sont pas conservées telles quelles : seul ce que vous enregistrez l&apos;est.
          </p>
          <p id="call-notes-count" className="text-xs text-muted-foreground">
            {length} / {NOTES_MAX}
            {length > 0 && length < NOTES_MIN ? ` (au moins ${NOTES_MIN} caractères)` : ""}
          </p>
        </div>
        {optOut && (
          <p role="alert" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-2.5 font-medium">
            {OPT_OUT_WARNING}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={!canPropose} onClick={propose}>
            {analysing ? "Analyse…" : "Proposer un résumé"}
          </Button>
          {cost !== null && form && <span className="text-xs text-muted-foreground">{costLabel(cost)}</span>}
        </div>

        {form && (
          <div className="space-y-4 border-t pt-4">
            <section className="space-y-2" aria-labelledby="cs-journal">
              <label className="flex items-center gap-2 font-medium" id="cs-journal">
                <input type="checkbox" className="size-4 accent-current" checked={form.journal.checked && !written.journal} disabled={written.journal || saving} onChange={(e) => patch({ journal: { ...form.journal, checked: e.target.checked } })} />
                Journal (appel){written.journal ? " : déjà écrit" : ""}
              </label>
              <Textarea aria-label="Texte du journal" rows={3} maxLength={limits.event} value={form.journal.text} disabled={written.journal || saving} onChange={(e) => patch({ journal: { ...form.journal, text: e.target.value } })} />
              {form.journalNote && <p className="text-xs text-muted-foreground">{form.journalNote}</p>}
            </section>

            {form.facts.length > 0 && (
              <section className="space-y-3" aria-labelledby="cs-facts">
                <p className="font-medium" id="cs-facts">
                  Mémoire client
                </p>
                {form.facts.map((f, i) => {
                  const done = written.facts.has(f.id);
                  const update = (next: Partial<typeof f>) => patch({ facts: form.facts.map((x) => (x.id === f.id ? { ...x, ...next } : x)) });
                  return (
                    <div key={f.id} className="space-y-1.5 rounded-lg border p-2.5">
                      <div className="grid gap-2 sm:grid-cols-[auto_11rem_1fr] sm:items-center">
                        <input type="checkbox" className="size-4 accent-current" aria-label={`Enregistrer le fait ${i + 1}`} checked={f.checked && !done} disabled={done || saving} onChange={(e) => update({ checked: e.target.checked })} />
                        <select aria-label={`Catégorie du fait ${i + 1}`} className={SELECT_CLASS} value={f.category} disabled={done || saving} onChange={(e) => update({ category: e.target.value as SummaryCategory })}>
                          {categories.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <Input aria-label={`Texte du fait ${i + 1}`} value={f.text} maxLength={limits.fact} disabled={done || saving} onChange={(e) => update({ text: e.target.value })} />
                      </div>
                      <p className="break-words text-xs text-muted-foreground">
                        {done ? "Déjà écrit. " : ""}d&apos;après : “{f.quote}”
                      </p>
                      {f.category === "INTERDIT" && !done && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          Interdit : le Concierge refusera toute demande contraire. Vérifiez le sens avec la citation avant de cocher.
                        </p>
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            {form.followUp && (
              <section className="space-y-2" aria-labelledby="cs-follow">
                <label className="flex items-center gap-2 font-medium" id="cs-follow">
                  <input type="checkbox" className="size-4 accent-current" checked={form.followUp.checked && !written.followUp} disabled={written.followUp || saving} onChange={(e) => patch({ followUp: form.followUp && { ...form.followUp, checked: e.target.checked } })} />
                  Relance{written.followUp ? " : déjà écrite" : ""}
                </label>
                <div className="grid gap-2 sm:grid-cols-[11rem_1fr]">
                  <div className="space-y-1">
                    <Label htmlFor="cs-follow-date">Jour (ouvré, à 9 h)</Label>
                    <Input id="cs-follow-date" type="date" value={form.followUp.date} disabled={written.followUp || saving} onChange={(e) => patch({ followUp: form.followUp && { ...form.followUp, date: e.target.value } })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cs-follow-note">Quoi rappeler</Label>
                    <Input id="cs-follow-note" value={form.followUp.note} maxLength={limits.followUp} disabled={written.followUp || saving} onChange={(e) => patch({ followUp: form.followUp && { ...form.followUp, note: e.target.value } })} />
                  </div>
                </div>
                <p className="break-words text-xs text-muted-foreground">d&apos;après : “{form.followUp.quote}”</p>
              </section>
            )}
            {form.followUpNote && <p className="text-xs text-muted-foreground">{form.followUpNote}</p>}
            {form.droppedFactsNote && <p className="text-xs text-muted-foreground">{form.droppedFactsNote}</p>}
            {!form.journal.text && form.facts.length === 0 && !form.followUp && <p className="text-muted-foreground">Rien d&apos;exploitable dans ces notes.</p>}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" disabled={nothing || saving || analysing} onClick={save}>
                {saving ? "Enregistrement…" : "Enregistrer la sélection"}
              </Button>
              <Button type="button" variant="ghost" disabled={saving} onClick={reset}>
                Tout effacer
              </Button>
            </div>
          </div>
        )}

        <p role="status" className={message && !message.ok ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}>
          {message?.text ?? ""}
        </p>
      </CardContent>
    </Card>
  );
}
