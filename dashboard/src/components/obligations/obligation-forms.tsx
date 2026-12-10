"use client";

import { useState, useTransition } from "react";

import { markObligationDone, saveObligationSettings, undoObligationDone } from "@/app/(app)/obligations/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Result = { ok: boolean; message: string } | null;

function Feedback({ result }: { result: Result }) {
  return (
    <p role="status" className={`text-sm ${result ? (result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive") : "sr-only"}`}>
      {result?.message ?? ""}
    </p>
  );
}

/** « Fait » : date (aujourd'hui par défaut, modifiable) et, pour l'URSSAF, le chiffre d'affaires déclaré. */
export function DoneForm({
  kind,
  period,
  today,
  needsAmount,
  title,
}: {
  kind: string;
  period: string;
  today: string;
  needsAmount: boolean;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [doneOn, setDoneOn] = useState(today);
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState<Result>(null);
  const id = `done-${kind}-${period}`;

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Marquer comme fait : ${title}`}>
        Fait
      </Button>
    );
  }

  const submit = () =>
    startTransition(async () => {
      setResult(null);
      const r = await markObligationDone({ kind, period, doneOn, amount: needsAmount ? amount : undefined });
      setResult(r);
      if (r.ok) setOpen(false);
    });

  return (
    <form
      className="w-full space-y-2 rounded-lg border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-date`}>Fait le</Label>
          <Input id={`${id}-date`} type="date" required max={today} value={doneOn} onChange={(e) => setDoneOn(e.target.value)} disabled={pending} />
        </div>
        {needsAmount && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-amount`}>Chiffre d’affaires déclaré (€)</Label>
            <Input
              id={`${id}-amount`}
              inputMode="decimal"
              required
              placeholder="1 234,56"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={pending}
            />
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Enregistrement…" : "Valider"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
          Fermer
        </Button>
      </div>
      <Feedback result={result} />
    </form>
  );
}

export function UndoButton({ kind, period, title }: { kind: string; period: string; title: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result>(null);
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        aria-label={`Annuler « fait » : ${title}`}
        onClick={() =>
          startTransition(async () => {
            setResult(await undoObligationDone({ kind, period }));
          })
        }
      >
        {pending ? "Annulation…" : "Annuler"}
      </Button>
      {result && !result.ok && <Feedback result={result} />}
    </div>
  );
}

export function SettingsForm({
  companyCreatedOn,
  urssafPeriodicity,
  domainRenewalOn,
}: {
  companyCreatedOn: string | null;
  urssafPeriodicity: "MONTHLY" | "QUARTERLY";
  domainRenewalOn: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [created, setCreated] = useState(companyCreatedOn ?? "");
  const [period, setPeriod] = useState<string>(urssafPeriodicity);
  const [domain, setDomain] = useState(domainRenewalOn ?? "");
  const [result, setResult] = useState<Result>(null);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setResult(null);
          setResult(await saveObligationSettings({ companyCreatedOn: created, urssafPeriodicity: period, domainRenewalOn: domain }));
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="ob-created">Création de la micro-entreprise</Label>
          <Input id="ob-created" type="date" value={created} onChange={(e) => setCreated(e.target.value)} disabled={pending} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ob-period">Déclaration URSSAF</Label>
          <select
            id="ob-period"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            disabled={pending}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
          >
            <option value="QUARTERLY">Trimestrielle</option>
            <option value="MONTHLY">Mensuelle</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ob-domain">Échéance du nom de domaine</Label>
          <Input id="ob-domain" type="date" value={domain} onChange={(e) => setDomain(e.target.value)} disabled={pending} />
        </div>
      </div>
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Enregistrement…" : "Enregistrer les réglages"}
      </Button>
      <Feedback result={result} />
    </form>
  );
}
