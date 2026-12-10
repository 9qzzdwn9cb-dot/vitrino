"use client";

import { AlertTriangle, Check, Trash2 } from "lucide-react";
import { useState } from "react";

import { addFollowUp, completeFollowUp, deleteFollowUp } from "@/app/(app)/commerces/[id]/crm-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { parisLocalToIso } from "./paris-time";
import { ResultNote, useRun } from "./use-run";

export type FollowUpView = { id: string; note: string; abs: string; rel: string; overdue: boolean; doneAbs: string | null };

export function FollowUpForm({ businessId, limit }: { businessId: string; limit: number }) {
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const { pending, result, run } = useRun();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const dueAt = parisLocalToIso(when);
        if (!dueAt) return run(async () => ({ ok: false, message: "Date invalide." }));
        run(() => addFollowUp(businessId, { dueAt, note }), () => {
          setWhen("");
          setNote("");
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="fu-when">Quand (heure de Paris)</Label>
          <Input id="fu-when" type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fu-note">Quoi rappeler</Label>
          <Input id="fu-note" required value={note} maxLength={limit} placeholder="ex. rappeler après son retour de vacances" onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !when || note.trim() === ""}>
          {pending ? "Ajout…" : "Ajouter la relance"}
        </Button>
        <ResultNote result={result} />
      </div>
    </form>
  );
}

export function FollowUpList({ businessId, open, done }: { businessId: string; open: FollowUpView[]; done: FollowUpView[] }) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const { pending, result, run } = useRun();
  return (
    <div className="space-y-4">
      {open.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucune relance prévue.</p>
      ) : (
        <ul className="divide-y text-sm">
          {open.map((f) => (
            <li key={f.id} className={`flex flex-wrap items-center justify-between gap-2 py-2.5 ${f.overdue ? "-mx-2 rounded-md bg-destructive/10 px-2" : ""}`}>
              <div className="min-w-0">
                <p className="break-words font-medium">{f.note}</p>
                <p className="text-xs text-muted-foreground">
                  {f.overdue && (
                    <span className="mr-2 inline-flex items-center gap-1 font-semibold text-destructive">
                      <AlertTriangle className="size-3.5" aria-hidden /> en retard
                    </span>
                  )}
                  {f.abs} · {f.rel}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={pending} onClick={() => run(() => completeFollowUp(businessId, f.id))}>
                  <Check className="size-4" /> Fait
                </Button>
                {confirming === f.id ? (
                  <>
                    <Button size="sm" variant="destructive" disabled={pending} onClick={() => run(() => deleteFollowUp(businessId, f.id), () => setConfirming(null))}>
                      Oui, supprimer
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                      Annuler
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" aria-label={`Supprimer la relance : ${f.note}`} onClick={() => setConfirming(f.id)}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ResultNote result={result} />
      {done.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer rounded-md py-1 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            Relances faites ({done.length})
          </summary>
          <ul className="mt-2 divide-y">
            {done.map((f) => (
              <li key={f.id} className="py-2">
                <p className="break-words">{f.note}</p>
                <p className="text-xs text-muted-foreground">
                  Prévue {f.abs} · faite {f.doneAbs}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
