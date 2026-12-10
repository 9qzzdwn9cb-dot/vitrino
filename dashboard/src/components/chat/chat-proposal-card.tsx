"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cn } from "cn";

import type { ActionResult } from "@/app/(app)/actions";
import { applyProposal, dismissProposal } from "@/app/(app)/equipe/discussion/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Proposal } from "@/lib/chat";

interface ChatProposalCardProps {
  messageId: string;
  proposal: Proposal;
  proposalStatus: "PENDING" | "APPLIED" | "DISMISSED" | null;
  agentDisplayName: string;
}

export function ChatProposalCard({
  messageId,
  proposal,
  proposalStatus,
  agentDisplayName,
}: ChatProposalCardProps) {
  const initialStatus = proposalStatus ?? "PENDING";
  const [status, setStatus] = useState<"PENDING" | "APPLIED" | "DISMISSED">(initialStatus);
  const [serverStatus, setServerStatus] = useState<"PENDING" | "APPLIED" | "DISMISSED">(initialStatus);
  if (proposalStatus && proposalStatus !== serverStatus) {
    setServerStatus(proposalStatus);
    setStatus(proposalStatus);
  }

  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const router = useRouter();

  function handleApply() {
    setResult(null);
    startTransition(async () => {
      const res = await applyProposal(messageId);
      setResult(res);
      if (res.ok) {
        setStatus("APPLIED");
        setConfirming(false);
        router.refresh();
      }
    });
  }

  function handleDismiss() {
    setResult(null);
    startTransition(async () => {
      const res = await dismissProposal(messageId);
      setResult(res);
      if (res.ok) {
        setStatus("DISMISSED");
        setConfirming(false);
        router.refresh();
      }
    });
  }

  const isInstructions = proposal.type === "INSTRUCTIONS";
  const isHunt = proposal.type === "HUNT";

  return (
    <div className="mt-3 space-y-2.5 rounded-lg border border-border/80 bg-card p-3 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <h4 className="text-xs font-semibold tracking-tight text-card-foreground">
          {isInstructions
            ? `Nouvelles consignes proposées pour ${agentDisplayName}`
            : "Mission proposée"}
        </h4>
        {status === "APPLIED" && (
          <Badge
            variant="secondary"
            className="border-emerald-600/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-medium"
          >
            Appliquée
          </Badge>
        )}
        {status === "DISMISSED" && (
          <Badge variant="outline" className="text-muted-foreground font-medium">
            Ignorée
          </Badge>
        )}
      </div>

      {proposal.summary && (
        <p className="text-xs text-muted-foreground leading-relaxed">{proposal.summary}</p>
      )}

      {isInstructions && (
        <details className="group rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground select-none">
            Voir les consignes proposées
          </summary>
          <div className="mt-2 border-t border-border/60 pt-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground max-h-56 overflow-y-auto">
            {proposal.instructions}
          </div>
        </details>
      )}

      {isHunt && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs rounded-md border border-border/60 bg-muted/30 p-2.5">
          <div>
            <span className="text-muted-foreground">Métier : </span>
            <span className="font-medium text-foreground">{proposal.niche}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Ville : </span>
            <span className="font-medium text-foreground">{proposal.city}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Nombre de lieux : </span>
            <span className="font-medium text-foreground">{proposal.max_places}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Génération des sites : </span>
            <span className="font-medium text-foreground">{proposal.generate ? "Oui" : "Non"}</span>
          </div>
        </div>
      )}

      {status === "PENDING" && (
        <div className="pt-0.5 space-y-2">
          {confirming ? (
            <div className="space-y-2 rounded-lg border border-primary/20 bg-muted/50 p-2.5">
              <p className="text-xs font-medium text-foreground">
                {isInstructions
                  ? `Confirmer l'application des consignes pour ${agentDisplayName} ?`
                  : `Confirmer le lancement de la mission (${proposal.niche} à ${proposal.city}) ?`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={pending} onClick={handleApply}>
                  {pending
                    ? "Exécution…"
                    : isInstructions
                    ? "Confirmer l'application"
                    : "Confirmer le lancement"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setConfirming(false)}
                >
                  Annuler
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={pending} onClick={() => setConfirming(true)}>
                {isInstructions ? "Appliquer" : "Lancer la mission"}
              </Button>
              <Button size="sm" variant="outline" disabled={pending} onClick={handleDismiss}>
                {pending ? "Traitement…" : "Ignorer"}
              </Button>
            </div>
          )}
        </div>
      )}

      {result && (
        <p
          role="status"
          className={cn(
            "text-xs font-medium pt-1",
            result.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"
          )}
        >
          {result.message}
        </p>
      )}
    </div>
  );
}
