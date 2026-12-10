"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { setAgentEnabled } from "@/app/(app)/equipe/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface AgentToggleProps {
  agentId: string;
  initialEnabled: boolean;
  displayName: string;
}

export function AgentToggle({ agentId, initialEnabled, displayName }: AgentToggleProps) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [confirmingDisable, setConfirmingDisable] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);

  function handleToggle(checked: boolean) {
    setResult(null);
    if (!checked) {
      setConfirmingDisable(true);
    } else {
      startTransition(async () => {
        const res = await setAgentEnabled(agentId, true);
        setResult(res);
        if (res.ok) setEnabled(true);
      });
    }
  }

  function confirmDisable() {
    startTransition(async () => {
      const res = await setAgentEnabled(agentId, false);
      setResult(res);
      if (res.ok) {
        setEnabled(false);
        setConfirmingDisable(false);
      }
    });
  }

  function cancelDisable() {
    setConfirmingDisable(false);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Switch
          id={`toggle-${agentId}`}
          checked={enabled}
          disabled={pending || confirmingDisable}
          onCheckedChange={handleToggle}
        />
        <Label htmlFor={`toggle-${agentId}`} className="cursor-pointer font-medium text-sm">
          {enabled ? "Actif" : "Désactivé"}
        </Label>
      </div>

      {confirmingDisable && (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3">
          <p className="text-sm font-medium text-destructive">
            Désactiver {displayName} ? L&apos;agent refusera toute mission.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={confirmDisable}
            >
              Oui, désactiver
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={cancelDisable}
            >
              Annuler
            </Button>
          </div>
        </div>
      )}

      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}
    </div>
  );
}
