"use client";

import { useState, useTransition } from "react";

import { refreshCertificate } from "@/app/(app)/commerces/[id]/domain-actions";
import { Button } from "@/components/ui/button";

/** Bouton « Demander / Revérifier le certificat » (Cloudflare for SaaS). */
export function CertificateRefresh({ businessId, label }: { businessId: string; label: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  return (
    <div className="space-y-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await refreshCertificate(businessId);
            setMessage({ ok: res.ok, text: res.message });
          })
        }
      >
        {pending ? "Vérification…" : label}
      </Button>
      <p role="status" className={message ? (message.ok ? "text-sm font-medium text-emerald-500" : "text-sm text-destructive") : "sr-only"}>
        {message?.text}
      </p>
    </div>
  );
}
