"use client";

import { useState, useTransition } from "react";

import { deleteCommitment, markCommitmentDone } from "@/app/(app)/commitments-actions";
import { Button } from "@/components/ui/button";

export type CommitmentRow = {
  id: string;
  businessId: string | null;
  title: string;
  /** Commerce concerné (liste globale) ; nul dans la fiche. */
  subject: string | null;
  receivedLabel: string;
  dueLabel: string;
  remaining: string;
  late: boolean;
  doneLabel: string | null;
  note: string | null;
  cancellable: boolean;
};

function Row({ row }: { row: CommitmentRow }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    startTransition(async () => {
      const r = await fn();
      setMessage({ ok: r.ok, text: r.message });
    });
  const done = row.doneLabel !== null;

  return (
    <li className={`space-y-2 rounded-xl border p-3 ${row.late ? "border-destructive/50 bg-destructive/5" : "bg-card"}`}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm font-medium">{row.title}</p>
          {row.subject && <p className="text-xs text-muted-foreground">{row.subject}</p>}
          <p className="text-xs text-muted-foreground">
            Reçue {row.receivedLabel} · échéance {row.dueLabel}
          </p>
        </div>
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
            done
              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
              : row.late
                ? "bg-destructive/10 text-destructive"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
          }`}
        >
          {done ? `Fait ${row.doneLabel}` : row.remaining}
        </span>
      </div>
      {row.note && <p className="break-words text-sm text-muted-foreground">{row.note}</p>}
      {!done && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => markCommitmentDone(row.id, row.businessId))}>
            Fait<span className="sr-only"> : {row.title}</span>
          </Button>
          {row.cancellable && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => deleteCommitment(row.id, row.businessId))}>
              Annuler<span className="sr-only"> la demande : {row.title}</span>
            </Button>
          )}
        </div>
      )}
      <p role="status" className={`text-sm ${message ? (message.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive") : "sr-only"}`}>
        {message?.text ?? ""}
      </p>
    </li>
  );
}

export function CommitmentList({ rows, emptyText }: { rows: CommitmentRow[]; emptyText: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <Row key={r.id} row={r} />
      ))}
    </ul>
  );
}
