"use client";

import { History } from "lucide-react";
import { useState, useTransition } from "react";

import { restoreVersion } from "@/app/(app)/commerces/[id]/edit-actions";
import { Button } from "@/components/ui/button";

export type VersionView = { id: string; source: string; note: string | null; date: string };

const SOURCES: Record<string, string> = { COPYWRITER: "Génération", EDIT: "Modification", RESTORE: "Retour arrière" };

export function VersionsList({ businessId, versions }: { businessId: string; versions: VersionView[] }) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const restore = (id: string) =>
    startTransition(async () => {
      setResult(await restoreVersion(businessId, id));
      setConfirming(null);
    });

  if (versions.length === 0) return <p className="text-sm text-muted-foreground">Aucune version enregistrée.</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y text-sm">
        {versions.map((v, i) => (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p>
                <span className="font-medium">{SOURCES[v.source] ?? v.source}</span>
                {i === 0 && <span className="ml-2 text-xs text-muted-foreground">(la plus récente)</span>}
              </p>
              <p className="text-xs text-muted-foreground">
                {v.date}
                {v.note ? ` · ${v.note.length > 80 ? `${v.note.slice(0, 80)}…` : v.note}` : ""}
              </p>
            </div>
            {i > 0 &&
              (confirming === v.id ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="destructive" disabled={pending} onClick={() => restore(v.id)}>
                    {pending ? "Retour…" : "Oui, revenir"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(null)}>
                    Annuler
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" disabled={pending} onClick={() => setConfirming(v.id)}>
                  <History className="size-4" /> Revenir à cette version
                </Button>
              ))}
          </li>
        ))}
      </ul>
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}
    </div>
  );
}
