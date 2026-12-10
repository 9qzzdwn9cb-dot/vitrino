"use client";

import { Sparkles } from "lucide-react";
import { useState, useTransition } from "react";

import { proposeEdit } from "@/app/(app)/commerces/[id]/edit-actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const MAX = 2000;

export function EditRequest({ businessId }: { businessId: string }) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const submit = () =>
    startTransition(async () => {
      setResult(null);
      const r = await proposeEdit(businessId, text);
      setResult(r);
      if (r.ok) setText(""); // vidé seulement en cas de succès
    });

  return (
    <div className="space-y-2">
      <label htmlFor="edit-request" className="text-sm font-medium">
        Demande du client
      </label>
      <Textarea
        id="edit-request"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        maxLength={MAX}
        disabled={pending}
        placeholder="Ex. : Titre : « Artisan fleuriste depuis 1998 », retirer les tulipes, dimanche 9h-13h…"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-xs ${text.length >= MAX ? "text-destructive" : "text-muted-foreground"}`}>
          {text.length} / {MAX}
        </span>
        <Button size="sm" disabled={pending || text.trim().length === 0} onClick={submit}>
          <Sparkles className="size-4" /> {pending ? "Analyse en cours (~10 s)…" : "Proposer les changements"}
        </Button>
      </div>
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}
    </div>
  );
}
