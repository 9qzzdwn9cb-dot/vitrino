"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { restoreVersion } from "@/app/(app)/equipe/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AgentVersion } from "@/lib/agents";

const dateFr = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

interface AgentInstructionsHistoryProps {
  agentId: string;
  currentInstructions: string;
  versions: AgentVersion[];
}

export function AgentInstructionsHistory({
  agentId,
  currentInstructions,
  versions,
}: AgentInstructionsHistoryProps) {
  const [confirmingVersionId, setConfirmingVersionId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);

  function handleRestore(versionId: string) {
    startTransition(async () => {
      const res = await restoreVersion(agentId, versionId);
      setResult(res);
      setConfirmingVersionId(null);
    });
  }

  if (versions.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune version dans l&apos;historique.</p>;
  }

  return (
    <div className="space-y-4">
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}

      <ul className="divide-y text-sm">
        {versions.map((v) => {
          const isCurrent = v.instructions === currentInstructions;
          const isConfirming = confirmingVersionId === v.id;

          return (
            <li key={v.id} className="py-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-foreground">
                    {dateFr.format(new Date(v.createdAt))}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {v.author ? `par ${v.author}` : "par le système"}
                  </span>
                  {isCurrent && <Badge variant="outline">Actuelle</Badge>}
                </div>

                {!isCurrent && (
                  <div>
                    {isConfirming ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-md border p-1.5 bg-muted/40">
                        <span className="text-xs text-muted-foreground">Restaurer cette version ?</span>
                        <Button
                          size="xs"
                          variant="default"
                          disabled={pending}
                          onClick={() => handleRestore(v.id)}
                        >
                          Confirmer
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => setConfirmingVersionId(null)}
                        >
                          Annuler
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          setResult(null);
                          setConfirmingVersionId(v.id);
                        }}
                      >
                        Restaurer
                      </Button>
                    )}
                  </div>
                )}
              </div>

              <details className="text-xs text-muted-foreground group">
                <summary className="cursor-pointer hover:text-foreground select-none">
                  Voir le contenu ({v.instructions.length} car.)
                </summary>
                <pre className="mt-2 max-h-60 overflow-auto rounded-lg border bg-muted/30 p-2.5 font-mono text-xs text-foreground whitespace-pre-wrap">
                  {v.instructions || "(Consignes vides)"}
                </pre>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
