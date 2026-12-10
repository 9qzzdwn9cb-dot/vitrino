"use client";

import { useState, useTransition } from "react";

import { createCommitment } from "@/app/(app)/commitments-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { isoToParisLocal, KIND_LABELS, NOTE_MAX, type CommitmentKind } from "@/lib/commitments";

type Result = { ok: boolean; message: string } | null;

/**
 * Formulaire « Nouvelle demande » : type, heure de réception (heure de Paris, maintenant par défaut), note facultative.
 * `kinds` à un seul élément = type imposé (violation de données). `receivedAt` pré-remplit l'heure (message entrant).
 */
export function CommitmentForm({
  businessId,
  kinds,
  triggerLabel,
  receivedAt,
  messageId,
  compact = false,
}: {
  businessId: string | null;
  kinds: readonly CommitmentKind[];
  triggerLabel: string;
  receivedAt?: string;
  messageId?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<CommitmentKind>(kinds[0]);
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<Result>(null);
  const id = `cm-${businessId ?? "breach"}-${messageId ?? "new"}`;

  if (!open) {
    return (
      <div className="space-y-1">
        <Button
          size="sm"
          variant={compact ? "ghost" : "outline"}
          onClick={() => {
            setWhen(isoToParisLocal(receivedAt ?? new Date()));
            setResult(null);
            setOpen(true);
          }}
        >
          {triggerLabel}
        </Button>
        <p role="status" className={`text-sm ${result ? (result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive") : "sr-only"}`}>
          {result?.message ?? ""}
        </p>
      </div>
    );
  }

  const submit = () =>
    startTransition(async () => {
      const r = await createCommitment({ businessId, kind, receivedAtLocal: when, note: note.trim(), messageId });
      setResult(r);
      if (r.ok) {
        setOpen(false);
        setNote("");
      }
    });

  return (
    <form
      className="w-full space-y-3 rounded-lg border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {kinds.length > 1 ? (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Type de demande</legend>
          {kinds.map((k) => (
            <label key={k} className="flex items-start gap-2 text-sm">
              <input type="radio" name={`${id}-kind`} className="mt-1" checked={kind === k} onChange={() => setKind(k)} disabled={pending} />
              <span>{KIND_LABELS[k]}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="text-sm font-medium">{KIND_LABELS[kinds[0]]}</p>
      )}
      <div className="space-y-1">
        <Label htmlFor={`${id}-when`}>{kinds[0] === "DATA_BREACH" ? "Prise de connaissance (heure de Paris)" : "Reçue le (heure de Paris)"}</Label>
        <Input id={`${id}-when`} type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} disabled={pending} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-note`}>Note (facultative)</Label>
        <Textarea
          id={`${id}-note`}
          rows={2}
          maxLength={NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={pending}
          aria-describedby={`${id}-help`}
        />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          Sans nom ni coordonnées de la personne. {NOTE_MAX} caractères au plus.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending || !when}>
          Démarrer le délai
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
          Fermer
        </Button>
      </div>
      <p role="status" className={`text-sm ${result ? (result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive") : "sr-only"}`}>
        {result?.message ?? ""}
      </p>
    </form>
  );
}
