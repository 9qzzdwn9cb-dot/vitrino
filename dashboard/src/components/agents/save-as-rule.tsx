"use client";

import { BookmarkPlus } from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { addAgentRule } from "@/app/(app)/equipe/rule-actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MAX_RULE_LENGTH } from "@/lib/agent-rules";

const AGENTS = {
  OUTREACH: { label: "Outreach", slug: "outreach" },
  COPYWRITER: { label: "Copywriter", slug: "copywriter" },
} as const;

export function SaveAsRule({
  agentName,
  prompt = "Enregistrer comme règle",
}: {
  agentName: keyof typeof AGENTS;
  prompt?: string;
}) {
  const id = useId();
  const agent = AGENTS[agentName];
  const [open, setOpen] = useState(false);
  const [rule, setRule] = useState("");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const added = result?.ok === true;
  const statusRef = useRef<HTMLParagraphElement>(null);

  const submit = () =>
    startTransition(async () => {
      const res = await addAgentRule(agentName, rule);
      setResult(res);
      if (res.ok) {
        setRule("");
        setOpen(false);
        // Le formulaire disparaît : le focus passe au message de confirmation.
        requestAnimationFrame(() => statusRef.current?.focus());
      }
    });

  return (
    <div className="space-y-2">
      {!open && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
          <BookmarkPlus className="size-4" aria-hidden="true" /> {prompt}
        </Button>
      )}
      {open && (
        <div className="space-y-1.5 rounded-lg border p-3">
          <label htmlFor={id} className="text-sm font-medium">
            Règle pour {agent.label}
          </label>
          <Textarea
            id={id}
            value={rule}
            rows={2}
            maxLength={MAX_RULE_LENGTH}
            onChange={(e) => setRule(e.target.value)}
            aria-describedby={`${id}-help`}
          />
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            Elle s&apos;ajoute à la fin de ses consignes, après les règles non négociables. {rule.length} / {MAX_RULE_LENGTH}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={pending || rule.trim().length < 3} onClick={submit}>
              Ajouter aux consignes
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
              Annuler
            </Button>
          </div>
        </div>
      )}
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className={`text-sm outline-none ${result?.ok === false ? "text-destructive" : result?.ok ? "text-emerald-500" : ""}`}
      >
        {result?.message}
        {added && (
          <>
            {" "}
            <Link href={`/equipe/${agent.slug}`} className="underline underline-offset-4">
              Voir les consignes
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
