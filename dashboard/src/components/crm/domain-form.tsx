"use client";

import { useState, useTransition } from "react";

import { removeCustomDomain, setCustomDomain } from "@/app/(app)/commerces/[id]/domain-actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export function DomainForm({ businessId, current }: { businessId: string; current: string | null }) {
  const [value, setValue] = useState(current ? current.replace(/^www\./, "") : "");
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function run(action: () => ReturnType<typeof setCustomDomain>) {
    startTransition(async () => {
      const res = await action();
      setMessage({ ok: res.ok, text: res.message });
      if (res.ok && !current) setValue("");
    });
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setCustomDomain(businessId, value));
      }}
    >
      <Label htmlFor="domain-input">Nom de domaine du client</Label>
      <div className="flex flex-wrap gap-2">
        <input
          id="domain-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="boulangerie-martin.fr"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="url"
          className="h-9 min-w-0 flex-1 basis-56 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Button type="submit" size="sm" disabled={pending || !value.trim()}>
          Enregistrer
        </Button>
        {current && (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(() => removeCustomDomain(businessId))}>
            Retirer le domaine
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Adresse principale : www.&lt;domaine&gt; (le domaine nu est redirigé vers www).</p>
      {message && (
        <p role="status" className={message.ok ? "text-sm font-medium text-emerald-500" : "text-sm text-destructive"}>
          {message.text}
        </p>
      )}
    </form>
  );
}
