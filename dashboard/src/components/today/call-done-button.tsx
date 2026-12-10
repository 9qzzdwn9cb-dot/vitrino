"use client";

import { useState, useTransition } from "react";

import { markCalled } from "@/app/(app)/call-actions";
import { Button } from "@/components/ui/button";

export function CallDoneButton({ businessId, name, label = "Appelé" }: { businessId: string; name: string; label?: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await markCalled(businessId);
            setError(r.ok ? null : r.message);
          })
        }
      >
        {pending ? "Enregistrement…" : label}
        <span className="sr-only"> : {name}</span>
      </Button>
      {error && (
        <p role="status" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
