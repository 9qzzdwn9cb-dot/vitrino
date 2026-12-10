"use client";

import { useState, useTransition } from "react";

import { setContactStatus } from "@/app/(app)/contacts/actions";
import { Button } from "@/components/ui/button";

export function ContactActions({ id }: { id: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const change = (status: "HANDLED" | "SPAM") =>
    startTransition(async () => {
      const result = await setContactStatus(id, status);
      setMessage(result.ok ? null : result.message);
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={pending} onClick={() => change("HANDLED")}>
        Traité
      </Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => change("SPAM")}>
        Spam
      </Button>
      {message && (
        <span role="status" className="text-xs text-destructive">
          {message}
        </span>
      )}
    </div>
  );
}
