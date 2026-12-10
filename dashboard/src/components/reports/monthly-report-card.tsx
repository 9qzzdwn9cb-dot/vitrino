"use client";

import { useState, useTransition } from "react";

import { markMonthlyReportSent, unmarkMonthlyReportSent } from "@/app/(app)/commerces/[id]/report-actions";
import { CopyButton } from "@/components/crm/copy-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatParisDate } from "@/lib/paris-date";

type Props = {
  businessId: string;
  month: string;
  monthLabel: string;
  text: string;
  weak: boolean;
  sentAt: string | null;
};

/** Bilan mensuel à copier (WhatsApp ou SMS) : l'envoi reste manuel, le fondateur le marque ici. */
export function MonthlyReportCard({ businessId, month, monthLabel, text, weak, sentAt }: Props) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function run(action: typeof markMonthlyReportSent) {
    startTransition(async () => {
      const res = await action(businessId, month);
      setMessage({ ok: res.ok, text: res.message });
    });
  }

  const sentDate = sentAt ? formatParisDate(sentAt) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Bilan de {monthLabel}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3">{text}</p>
        {weak && <p className="text-muted-foreground">Bilan faible : à envoyer ou non selon vous.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={text} />
          {sentAt ? (
            <>
              <span className="font-medium text-emerald-600 dark:text-emerald-400">Envoyé le {sentDate ?? "—"}</span>
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(unmarkMonthlyReportSent)}>
                Annuler l&apos;envoi
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" disabled={pending} onClick={() => run(markMonthlyReportSent)}>
              Marquer comme envoyé
            </Button>
          )}
        </div>
        <p role="status" className={message && !message.ok ? "text-destructive" : "text-muted-foreground"}>
          {message?.text ?? ""}
        </p>
      </CardContent>
    </Card>
  );
}
