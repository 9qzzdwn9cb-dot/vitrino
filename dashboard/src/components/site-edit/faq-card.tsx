"use client";

import { ArrowDown, ArrowUp, Plus, Trash2, Wand2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";

import { saveFaq, suggestFaq } from "@/app/(app)/commerces/[id]/extras-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  FAQ_ANSWER_MAX,
  FAQ_MAX_ITEMS,
  FAQ_MIN_DISPLAYED,
  FAQ_QUESTION_MAX,
  validateFaq,
  type FaqItem,
} from "@/lib/site-extras";

type Row = FaqItem & { key: number };

function Counter({ value, max }: { value: number; max: number }) {
  return <span className={`text-xs ${value > max ? "text-destructive" : "text-muted-foreground"}`}>{value}/{max}</span>;
}

export function FaqCard({ businessId, initial, isV2 }: { businessId: string; initial: FaqItem[]; isV2: boolean }) {
  const nextKey = useRef(initial.length);
  const [rows, setRows] = useState<Row[]>(() => initial.map((item, key) => ({ ...item, key })));
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [proposal, setProposal] = useState<FaqItem[] | null>(null);

  if (!isV2) {
    return <p className="text-sm text-muted-foreground">Passez d&apos;abord le site en v2 (carte « Mise en page ») pour ajouter une FAQ.</p>;
  }

  const items: FaqItem[] = rows.map(({ question, answer }) => ({ question, answer }));
  const errors = validateFaq(items);
  const filled = rows.filter((r) => r.question.trim() && r.answer.trim()).length;
  const hasContent = rows.some((r) => r.question.trim() || r.answer.trim());

  const edit = (next: Row[]) => {
    setResult(null);
    setRows(next);
  };
  const patch = (key: number, change: Partial<FaqItem>) => edit(rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const move = (index: number, delta: -1 | 1) => {
    const next = [...rows];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    edit(next);
  };
  const add = () => edit([...rows, { key: nextKey.current++, question: "", answer: "" }]);
  const apply = (suggested: FaqItem[]) => {
    edit(suggested.map((item) => ({ ...item, key: nextKey.current++ })));
    setProposal(null);
  };

  const submit = () =>
    startTransition(async () => {
      setResult(await saveFaq(businessId, items));
    });

  const suggest = () =>
    startTransition(async () => {
      const res = await suggestFaq(businessId);
      if (!res.ok) return setResult({ ok: false, message: res.message });
      setResult(null);
      if (hasContent) setProposal(res.items);
      else apply(res.items);
    });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Questions fréquentes affichées sur le site, avec les données structurées pour Google. La FAQ s&apos;affiche à partir de {FAQ_MIN_DISPLAYED} questions.
      </p>
      <p className="text-sm" aria-live="polite">
        {filled} question{filled > 1 ? "s" : ""} complète{filled > 1 ? "s" : ""} sur {FAQ_MAX_ITEMS} maximum
        {filled < FAQ_MIN_DISPLAYED && rows.length > 0 ? ` : encore ${FAQ_MIN_DISPLAYED - filled} pour que la FAQ s'affiche.` : "."}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={pending} onClick={suggest}>
          <Wand2 /> Proposer à partir des données
        </Button>
        <Button size="sm" variant="outline" disabled={pending || rows.length >= FAQ_MAX_ITEMS} onClick={add}>
          <Plus /> Ajouter une question
        </Button>
      </div>

      {proposal && (
        <div role="alertdialog" aria-label="Remplacer la FAQ actuelle" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">Remplacer vos {rows.length} question(s) par les {proposal.length} proposées ?</p>
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
            {proposal.map((item) => (
              <li key={item.question}>{item.question}</li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Rien n&apos;est publié tant que vous n&apos;enregistrez pas.</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => apply(proposal)}>
              Remplacer
            </Button>
            <Button size="sm" variant="outline" onClick={() => setProposal(null)}>
              Garder les miennes
            </Button>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucune question pour l&apos;instant.</p>
      ) : (
        <ol className="space-y-3">
          {rows.map((row, i) => {
            const n = i + 1;
            return (
              <li key={row.key} className="space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">Question {n}</span>
                  <div className="flex items-center gap-1">
                    <Button size="icon-sm" variant="outline" aria-label={`Monter la question ${n}`} disabled={pending || i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp />
                    </Button>
                    <Button size="icon-sm" variant="outline" aria-label={`Descendre la question ${n}`} disabled={pending || i === rows.length - 1} onClick={() => move(i, 1)}>
                      <ArrowDown />
                    </Button>
                    <Button size="icon-sm" variant="outline" aria-label={`Supprimer la question ${n}`} disabled={pending} onClick={() => edit(rows.filter((r) => r.key !== row.key))}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <Label htmlFor={`faq-q-${row.key}`} className="text-xs text-muted-foreground">
                      Question
                    </Label>
                    <Counter value={row.question.length} max={FAQ_QUESTION_MAX} />
                  </div>
                  <Input id={`faq-q-${row.key}`} value={row.question} disabled={pending} onChange={(e) => patch(row.key, { question: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <Label htmlFor={`faq-a-${row.key}`} className="text-xs text-muted-foreground">
                      Réponse
                    </Label>
                    <Counter value={row.answer.length} max={FAQ_ANSWER_MAX} />
                  </div>
                  <Textarea id={`faq-a-${row.key}`} rows={3} value={row.answer} disabled={pending} onChange={(e) => patch(row.key, { answer: e.target.value })} />
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {errors.length > 0 && (
        <ul role="alert" className="list-disc space-y-0.5 pl-5 text-sm text-destructive">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending || errors.length > 0} onClick={submit}>
          {pending ? "Enregistrement…" : "Enregistrer la FAQ"}
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
      </div>
    </div>
  );
}
