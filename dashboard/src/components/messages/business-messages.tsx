"use client";

import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { recordReply } from "@/app/(app)/messages/actions";
import { CommitmentForm } from "@/components/commitments/commitment-form";
import { BUSINESS_KINDS } from "@/lib/commitments";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export type MessageView = {
  id: string;
  direction: "OUTBOUND" | "INBOUND";
  channel: string;
  content: string;
  date: string;
  /** ISO : heure du message, pré-remplit « Démarrer un délai ». */
  createdAt?: string;
};

/** Historique des échanges + saisie d'une réponse reçue sur le téléphone (dont « STOP »). */
export function BusinessMessages({ businessId, messages }: { businessId: string; messages: MessageView[] }) {
  const [pending, startTransition] = useTransition();
  const [channel, setChannel] = useState<"SMS" | "WHATSAPP">("SMS");
  const [reply, setReply] = useState("");
  const [result, setResult] = useState<ActionResult | null>(null);

  function save() {
    startTransition(async () => {
      const res = await recordReply(businessId, channel, reply);
      setResult(res);
      if (res.ok) setReply("");
    });
  }

  return (
    <div className="space-y-4">
      {messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun échange pour l&apos;instant.</p>
      ) : (
        <ul className="space-y-2">
          {messages.map((m) => (
            <li key={m.id} className={`rounded-lg p-3 text-sm ${m.direction === "OUTBOUND" ? "bg-muted" : "border"}`}>
              <p className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                {m.direction === "OUTBOUND" ? <ArrowUpRight className="size-3" /> : <ArrowDownLeft className="size-3" />}
                {m.direction === "OUTBOUND" ? "Envoyé" : "Reçu"} · {m.channel} · {m.date}
              </p>
              <p className="whitespace-pre-wrap">{m.content}</p>
              {m.direction === "INBOUND" && m.createdAt && (
                <div className="mt-2">
                  <CommitmentForm
                    businessId={businessId}
                    kinds={BUSINESS_KINDS}
                    triggerLabel="Démarrer un délai"
                    receivedAt={m.createdAt}
                    messageId={m.id}
                    compact
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-2 rounded-lg border p-3">
        <p className="text-sm font-medium">Le commerçant a répondu ?</p>
        <p className="text-xs text-muted-foreground">
          Recopiez sa réponse. Une réponse « STOP » bloque définitivement tout nouveau message vers ce commerce.
        </p>
        <div className="flex gap-2 text-sm">
          {(["SMS", "WHATSAPP"] as const).map((c) => (
            <label key={c} className="flex items-center gap-1">
              <input type="radio" name={`channel-${businessId}`} checked={channel === c} onChange={() => setChannel(c)} />
              {c === "SMS" ? "SMS" : "WhatsApp"}
            </label>
          ))}
        </div>
        <Textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2} aria-label="Réponse reçue" maxLength={2000} />
        <Button size="sm" variant="outline" disabled={pending || !reply.trim()} onClick={save}>
          Enregistrer la réponse
        </Button>
        {result && (
          <p role="status" className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>
            {result.message}
          </p>
        )}
      </div>
    </div>
  );
}
