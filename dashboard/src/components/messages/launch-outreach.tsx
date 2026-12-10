"use client";

import { Megaphone } from "lucide-react";
import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { launchOutreach } from "@/app/(app)/messages/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function LaunchOutreach({ readyCount }: { readyCount: number }) {
  const [pending, startTransition] = useTransition();
  const [limit, setLimit] = useState(Math.min(Math.max(readyCount, 1), 10));
  const [result, setResult] = useState<ActionResult | null>(null);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {readyCount > 0
          ? `${readyCount} commerce(s) « Prêt à envoyer » sans message pour l'instant.`
          : "Aucun commerce « Prêt à envoyer » en attente : validez d'abord des sites dans le Pipeline."}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="outreach-limit">Nombre de brouillons</Label>
          <Input id="outreach-limit" type="number" min={1} max={20} value={limit} className="w-24"
            onChange={(e) => setLimit(Number(e.target.value))} />
        </div>
        <Button disabled={pending || readyCount === 0} onClick={() => startTransition(async () => setResult(await launchOutreach(limit)))}>
          <Megaphone className="size-4" /> {pending ? "Lancement…" : "Rédiger les messages"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">~0,4 centime par brouillon (Gemini). Rien n&apos;est envoyé automatiquement.</p>
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}
    </div>
  );
}
