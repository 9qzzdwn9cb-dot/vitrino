"use client";

import { useState, useTransition } from "react";

import { markReferralSent, unmarkReferralSent } from "@/app/(app)/commerces/[id]/referral-actions";
import { CopyButton } from "@/components/crm/copy-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatParisDate } from "@/lib/paris-date";

type Props = {
  businessId: string;
  text: string;
  sentAt: string | null;
  /** Les chiffres n'ont pas pu être lus : le texte n'en contient pas. */
  statsFailed: boolean;
};

/** Demande de parrainage à copier (WhatsApp ou SMS) : l'envoi reste manuel, le fondateur le marque ici. */
export function ReferralCard({ businessId, text, sentAt, statsFailed }: Props) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function run(action: typeof markReferralSent) {
    startTransition(async () => {
      const res = await action(businessId);
      setMessage({ ok: res.ok, text: res.message });
    });
  }

  const sentDate = sentAt ? formatParisDate(sentAt) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Parrainage</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3">{text}</p>
        {statsFailed && <p className="text-muted-foreground">Chiffres indisponibles : le message n&apos;en cite pas.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={text} />
          {sentAt ? (
            <>
              <span className="font-medium text-emerald-600 dark:text-emerald-400">Envoyée le {sentDate ?? "—"}</span>
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(unmarkReferralSent)}>
                Annuler l&apos;envoi
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" disabled={pending} onClick={() => run(markReferralSent)}>
              Marquer comme envoyée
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
