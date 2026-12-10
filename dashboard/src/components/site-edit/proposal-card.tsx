"use client";

import { ArrowRight, Check, TriangleAlert, X } from "lucide-react";
import { useState, useTransition } from "react";

import { applyEdit, rejectEdit } from "@/app/(app)/commerces/[id]/edit-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { EditProposal } from "@/lib/site-edits-types";

export function ProposalCard({
  proposal,
  businessId,
  onDone,
}: {
  proposal: EditProposal;
  businessId: string;
  /** Appelé après application/rejet réussi : la fiche se recharge et la carte disparaît, le parent garde le message. */
  onDone: (message: string, applied: boolean) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [values, setValues] = useState<Record<number, string>>({});
  const [confirmReject, setConfirmReject] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const current = (index: number, after: string | null) => values[index] ?? after ?? "";

  const apply = () =>
    startTransition(async () => {
      // Uniquement les valeurs réellement modifiées par rapport à la proposition.
      const overrides: Record<string, string> = {};
      for (const c of proposal.changes) {
        const v = values[c.index];
        if (c.editable && v !== undefined && v !== (c.after ?? "")) overrides[String(c.index)] = v;
      }
      const r = await applyEdit(businessId, proposal.id, overrides);
      setResult(r);
      if (r.ok) onDone(r.message, true);
    });

  const reject = () =>
    startTransition(async () => {
      const r = await rejectEdit(businessId, proposal.id);
      setResult(r);
      if (r.ok) onDone(r.message, false);
      setConfirmReject(false);
    });

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">Demande : « {proposal.request} »</p>
      {proposal.summary && <p className="text-sm font-medium">{proposal.summary}</p>}

      <ul className="space-y-3">
        {proposal.changes.map((c) => {
          const id = `chg-${proposal.id}-${c.index}`;
          const multiline = (c.after ?? c.before ?? "").includes("\n");
          return (
            <li key={c.index} className="space-y-1 text-sm">
              <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">
                {c.label}
              </label>
              {c.before !== null && (
                <p className="whitespace-pre-wrap break-words text-muted-foreground line-through decoration-muted-foreground/60">{c.before}</p>
              )}
              <div className="flex items-start gap-1.5">
                <ArrowRight className="mt-2 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {c.editable ? (
                  multiline ? (
                    <Textarea id={id} rows={4} maxLength={2000} value={current(c.index, c.after)} disabled={pending}
                      onChange={(e) => setValues((v) => ({ ...v, [c.index]: e.target.value }))} />
                  ) : (
                    <Input id={id} maxLength={2000} value={current(c.index, c.after)} disabled={pending}
                      onChange={(e) => setValues((v) => ({ ...v, [c.index]: e.target.value }))} />
                  )
                ) : (
                  <p id={id} className="min-w-0 whitespace-pre-wrap break-words pt-1 font-medium">
                    {c.after ?? <span className="font-normal text-muted-foreground">(supprimé)</span>}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {proposal.unsupported.length > 0 && (
        <div className="flex gap-2 rounded-lg bg-amber-500/10 p-2 text-sm text-amber-500">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div>
            <p className="font-medium">Non pris en charge :</p>
            <ul className="list-disc pl-4">
              {proposal.unsupported.map((u, i) => (
                <li key={i}>{u}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {(
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={pending} onClick={apply}>
            <Check className="size-4" /> {pending ? "Application…" : "Appliquer"}
          </Button>
          {confirmReject ? (
            <>
              <Button size="sm" variant="destructive" disabled={pending} onClick={reject}>
                Oui, rejeter
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmReject(false)}>
                Annuler
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirmReject(true)}>
              <X className="size-4" /> Rejeter
            </Button>
          )}
        </div>
      )}
      {result && !result.ok && (
        <p role="status" className="text-sm text-destructive">
          {result.message}
        </p>
      )}
    </div>
  );
}
