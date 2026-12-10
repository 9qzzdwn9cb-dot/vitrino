"use client";

import { Activity, Eye, FileText, MessageSquareReply, Send, Tag, Trash2, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { addEvent, deleteEvent } from "@/app/(app)/commerces/[id]/crm-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

import { parisLocalToIso } from "./paris-time";
import { ResultNote, useRun } from "./use-run";

export type JournalView = {
  key: string;
  source: "MANUAL" | "MESSAGE_IN" | "MESSAGE_OUT" | "VISITS" | "SITE" | "STATUS";
  eventId: string | null;
  title: string;
  content: string | null;
  by: string | null;
  abs: string;
  rel: string;
};

const ICONS: Record<JournalView["source"], { icon: LucideIcon; label: string }> = {
  MANUAL: { icon: FileText, label: "Note manuelle" },
  MESSAGE_IN: { icon: MessageSquareReply, label: "Message reçu" },
  MESSAGE_OUT: { icon: Send, label: "Message envoyé" },
  VISITS: { icon: Eye, label: "Visites" },
  SITE: { icon: Activity, label: "Site" },
  STATUS: { icon: Tag, label: "Statut" },
};

export function JournalForm({ businessId, kinds, limit }: { businessId: string; kinds: { value: string; label: string }[]; limit: number }) {
  const [kind, setKind] = useState(kinds[0].value);
  const [content, setContent] = useState("");
  const [when, setWhen] = useState("");
  const { pending, result, run } = useRun();

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const occurredAt = when ? parisLocalToIso(when) : undefined;
        if (when && !occurredAt) return run(async () => ({ ok: false, message: "Date invalide." }));
        run(() => addEvent(businessId, { kind, content, occurredAt: occurredAt ?? undefined }), () => {
          setContent("");
          setWhen("");
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="ev-kind">Type</Label>
          <select
            id="ev-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ev-when">Date et heure (Paris, facultatif)</Label>
          <Input id="ev-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ev-content">Ce qui s&apos;est passé</Label>
        <Textarea id="ev-content" value={content} maxLength={limit} required onChange={(e) => setContent(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || content.trim() === ""}>
          {pending ? "Ajout…" : "Ajouter au journal"}
        </Button>
        <ResultNote result={result} />
      </div>
    </form>
  );
}

export function JournalList({ businessId, entries }: { businessId: string; entries: JournalView[] }) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const { pending, result, run } = useRun();

  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Rien dans le journal pour l&apos;instant.</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y text-sm">
        {entries.map((e) => {
          const { icon: Icon, label } = ICONS[e.source];
          return (
            <li key={e.key} className="flex items-start gap-3 py-2.5">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label={label} role="img" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{e.title}</p>
                <p className="text-xs text-muted-foreground">
                  <time>{e.rel}</time> · {e.abs}
                  {e.by ? ` · ${e.by}` : ""}
                </p>
                {e.content && <p className="mt-1 whitespace-pre-wrap break-words">{e.content}</p>}
              </div>
              {e.source === "MANUAL" &&
                e.eventId &&
                (confirming === e.eventId ? (
                  <div className="flex shrink-0 gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={pending}
                      onClick={() => run(() => deleteEvent(businessId, e.eventId!), () => setConfirming(null))}
                    >
                      {pending ? "Suppression…" : "Oui, supprimer"}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(null)}>
                      Annuler
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => setConfirming(e.eventId)} aria-label={`Supprimer la note : ${e.title}`}>
                    <Trash2 className="size-4" /> Supprimer
                  </Button>
                ))}
            </li>
          );
        })}
      </ul>
      <ResultNote result={result} />
    </div>
  );
}
