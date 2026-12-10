"use client";

import { useState } from "react";

import { SaveAsRule } from "@/components/agents/save-as-rule";
import { EditRequest } from "@/components/site-edit/edit-request";
import { ProposalCard } from "@/components/site-edit/proposal-card";
import type { EditHistoryItem, EditProposal } from "@/lib/site-edits-types";

export type HistoryView = EditHistoryItem & { date: string };

export function EditPanel({
  businessId,
  siteUrl,
  proposals,
  history,
}: {
  businessId: string;
  siteUrl: string;
  proposals: EditProposal[];
  history: HistoryView[];
}) {
  const [notice, setNotice] = useState<{ message: string; applied: boolean } | null>(null);

  return (
    <div className="space-y-4">
      <EditRequest businessId={businessId} />

      {notice && (
        <p role="status" className="text-sm text-emerald-500">
          {notice.message}{" "}
          {notice.applied && (
            <a href={siteUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              Voir le site ↗
            </a>
          )}
        </p>
      )}

      {proposals.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-medium">Propositions en attente</h3>
          {proposals.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              businessId={businessId}
              onDone={(message, applied) => setNotice({ message, applied })}
            />
          ))}
        </div>
      )}

      {history.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">Dernières demandes</h3>
          <ul className="divide-y text-sm">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 truncate">
                  <span className={h.applied ? "text-emerald-500" : "text-muted-foreground"}>{h.applied ? "Appliquée" : "Rejetée"}</span>
                  {h.request ? ` · ${h.request.length > 70 ? `${h.request.slice(0, 70)}…` : h.request}` : ""}
                </span>
                <span className="text-xs text-muted-foreground">{h.date}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1 border-t pt-3">
        <p className="text-sm text-muted-foreground">Une correction à retenir pour les prochains sites ?</p>
        <SaveAsRule agentName="COPYWRITER" />
      </div>
    </div>
  );
}
