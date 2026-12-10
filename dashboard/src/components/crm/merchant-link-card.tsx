"use client";

import { useState, useTransition } from "react";

import { createMerchantLink, revokeMerchantLink } from "@/app/(app)/commerces/[id]/merchant-link-actions";
import { CopyButton } from "@/components/crm/copy-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { merchantLinkLabel, type MerchantLinkState } from "@/lib/merchant-link";

type Props = {
  businessId: string;
  /** null = lecture impossible (« État du lien indisponible »). */
  state: MerchantLinkState | null;
};

/** Lien de gestion du commerçant (/gerer) : création, URL affichée une seule fois, révocation. */
export function MerchantLinkCard({ businessId, state }: Props) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"create" | "revoke" | null>(null);
  const hasLink = state?.active === true;

  function create() {
    setConfirm(null);
    startTransition(async () => {
      const res = await createMerchantLink(businessId);
      if (res.ok) setUrl(res.url);
      setMessage({ ok: res.ok, text: res.message });
    });
  }

  function revoke() {
    setConfirm(null);
    startTransition(async () => {
      const res = await revokeMerchantLink(businessId);
      if (res.ok) setUrl(null);
      setMessage({ ok: res.ok, text: res.message });
    });
  }

  return (
    <Card id="lien-gestion">
      <CardHeader>
        <CardTitle>Lien de gestion du commerçant</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p role="status" className={state ? "text-muted-foreground" : "text-destructive"}>
          {state ? merchantLinkLabel(state) : "État du lien indisponible"}
        </p>
        <p className="text-muted-foreground">Le commerçant y pose un bandeau de fermeture et envoie des photos. Valable 90 jours.</p>

        {url && (
          <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3">
            <label htmlFor="merchant-link-url" className="font-medium">
              Lien à envoyer (affiché une seule fois)
            </label>
            <input
              id="merchant-link-url"
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-md border bg-background px-2 py-1 font-mono text-xs"
            />
            <CopyButton text={url} />
            <p className="text-muted-foreground">Envoyez-le au commerçant par SMS ou WhatsApp ; il ne sera plus affiché.</p>
          </div>
        )}

        {confirm === null ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={pending} onClick={() => (hasLink ? setConfirm("create") : create())}>
              {pending ? "Un instant…" : hasLink ? "Créer un nouveau lien" : "Créer un lien"}
            </Button>
            {hasLink && (
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setConfirm("revoke")}>
                Révoquer
              </Button>
            )}
          </div>
        ) : (
          <div role="group" aria-label="Confirmation" className="space-y-2 rounded-lg border p-3">
            <p className="font-medium">{confirm === "create" ? "L'ancien lien ne fonctionnera plus." : "Le lien actuel ne fonctionnera plus."}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={pending} onClick={confirm === "create" ? create : revoke}>
                {confirm === "create" ? "Créer le nouveau lien" : "Révoquer le lien"}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(null)}>
                Annuler
              </Button>
            </div>
          </div>
        )}

        <p role="status" className={message && !message.ok ? "text-destructive" : "text-muted-foreground"}>
          {message?.text ?? ""}
        </p>
      </CardContent>
    </Card>
  );
}
