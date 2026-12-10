"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { markSiretVerified } from "@/app/(app)/commerces/[id]/hunter-actions";
import { Button } from "@/components/ui/button";
import { siretRegistryUrl } from "@/lib/hunter";

export function SiretAlert({ businessId, siret }: { businessId: string; siret: string | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  return (
    <div role="alert" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
      <p className="font-medium">SIRET à vérifier : aucun SMS possible</p>
      <p className="text-muted-foreground">Le rapprochement avec l’annuaire des entreprises n’est pas certain. Vérifiez l’établissement avant tout envoi.</p>
      <div className="flex flex-wrap items-center gap-3">
        {siret && (
          <a
            href={siretRegistryUrl(siret)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Voir la fiche officielle (nouvel onglet)
          </a>
        )}
        {siret ? (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const r = await markSiretVerified(businessId);
                setMessage({ ok: r.ok, text: r.message });
                if (r.ok) router.refresh();
              })
            }
          >
            {pending ? "Enregistrement…" : "SIRET vérifié"}
          </Button>
        ) : (
          <p className="text-muted-foreground">Aucun SIRET enregistré : cette fiche ne peut pas être validée ni prospectée.</p>
        )}
      </div>
      {message && (
        <p role="status" className={message.ok ? "text-emerald-700" : "text-destructive"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
