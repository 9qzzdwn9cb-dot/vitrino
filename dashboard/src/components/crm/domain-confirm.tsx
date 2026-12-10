"use client";

import { useState, useTransition } from "react";

import { confirmCustomDomain, unconfirmCustomDomain } from "@/app/(app)/commerces/[id]/domain-actions";
import { Button } from "@/components/ui/button";

/** Confirmation du branchement : active ou coupe la redirection 301 de la démo vers le domaine du client. */
export function DomainConfirm({ businessId, confirmedSince }: { businessId: string; confirmedSince: string | null }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function run(action: () => ReturnType<typeof confirmCustomDomain>) {
    startTransition(async () => {
      const res = await action();
      setMessage({ ok: res.ok, text: res.message });
    });
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      {confirmedSince ? (
        <>
          <p className="font-medium">Redirection active depuis le {confirmedSince}</p>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(() => unconfirmCustomDomain(businessId))}>
            Désactiver la redirection
          </Button>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">Vérifie le DNS et le HTTPS, puis redirige l&apos;adresse de démo vers ce domaine (301).</p>
          <Button type="button" size="sm" disabled={pending} onClick={() => run(() => confirmCustomDomain(businessId))}>
            {pending ? "Vérification…" : "Confirmer le branchement"}
          </Button>
        </>
      )}
      <p role="status" className={message ? (message.ok ? "text-sm font-medium text-emerald-500" : "text-sm text-destructive") : "sr-only"}>
        {message?.text}
      </p>
    </div>
  );
}
