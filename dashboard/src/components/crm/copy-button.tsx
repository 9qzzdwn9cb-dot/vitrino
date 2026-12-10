"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/** Copie un texte dans le presse-papiers ; annonce « Copié » (role="status"). */
export function CopyButton({ text, label = "Copier" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "done" | "error">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
      setTimeout(() => setState("idle"), 2500);
    } catch {
      setState("error");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        {label}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {state === "done" ? "Copié" : state === "error" ? "Copie impossible : sélectionnez le texte." : ""}
      </span>
    </span>
  );
}
