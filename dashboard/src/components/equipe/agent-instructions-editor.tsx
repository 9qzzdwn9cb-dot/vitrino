"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { updateInstructions } from "@/app/(app)/equipe/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface AgentInstructionsEditorProps {
  agentId: string;
  initialInstructions: string;
  maxLength?: number;
}

export function AgentInstructionsEditor({
  agentId,
  initialInstructions,
  maxLength = 4000,
}: AgentInstructionsEditorProps) {
  const [instructions, setInstructions] = useState(initialInstructions);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);

  // Les consignes côté serveur ont changé (enregistrement, restauration d'une version) :
  // on resynchronise le texte sans recréer le composant, pour garder le message de résultat.
  // (Ajustement d'état pendant le rendu, recommandé par React plutôt qu'un useEffect.)
  const [serverInstructions, setServerInstructions] = useState(initialInstructions);
  if (initialInstructions !== serverInstructions) {
    setServerInstructions(initialInstructions);
    setInstructions(initialInstructions);
  }

  const isUnchanged = instructions === initialInstructions;
  const isTooLong = instructions.length > maxLength;

  function handleSave() {
    setResult(null);
    startTransition(async () => {
      const res = await updateInstructions(agentId, instructions);
      setResult(res);
    });
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="agent-instructions" className="text-sm font-medium">
          Consignes
        </Label>
        <Textarea
          id="agent-instructions"
          value={instructions}
          onChange={(e) => {
            setInstructions(e.target.value);
            if (result) setResult(null);
          }}
          rows={10}
          placeholder="Aucune consigne spécifique…"
          disabled={pending}
          className="font-mono text-sm leading-relaxed"
        />
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between text-xs text-muted-foreground">
          <p>
            Ces consignes s&apos;ajoutent au prompt de l&apos;agent, après ses règles non négociables (qui ne peuvent pas être levées).
          </p>
          <span className={`shrink-0 ${isTooLong ? "font-bold text-destructive" : ""}`}>
            {instructions.length} / {maxLength}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={pending || isUnchanged || isTooLong}
          onClick={handleSave}
        >
          {pending ? "Enregistrement…" : "Enregistrer"}
        </Button>
        {result && (
          <p role="status" className={result.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
            {result.message}
          </p>
        )}
      </div>
    </div>
  );
}
