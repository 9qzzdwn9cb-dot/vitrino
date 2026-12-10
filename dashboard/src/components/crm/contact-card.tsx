"use client";

import { X } from "lucide-react";
import { useState } from "react";

import { updateContact } from "@/app/(app)/commerces/[id]/crm-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { ResultNote, useRun } from "./use-run";

const TAG_RE = /^[a-z0-9à-ÿ -]+$/;

export function ContactCard({
  businessId,
  initial,
  limits,
}: {
  businessId: string;
  initial: { contactName: string | null; bestTime: string | null; tags: string[] };
  limits: { contactName: number; bestTime: number; tags: number; tag: number };
}) {
  const [contactName, setContactName] = useState(initial.contactName ?? "");
  const [bestTime, setBestTime] = useState(initial.bestTime ?? "");
  const [tags, setTags] = useState(initial.tags);
  const [draft, setDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const { pending, result, run } = useRun();

  const addTag = () => {
    const t = draft.trim().toLowerCase();
    if (!t) return;
    if (!TAG_RE.test(t) || t.length > limits.tag) return setTagError(`Étiquette invalide : lettres, chiffres, espaces et tirets, ${limits.tag} caractères maximum.`);
    if (tags.length >= limits.tags && !tags.includes(t)) return setTagError(`${limits.tags} étiquettes maximum.`);
    setTagError(null);
    if (!tags.includes(t)) setTags([...tags, t]);
    setDraft("");
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateContact(businessId, { contactName, bestTime, tags }));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="crm-contact-name">Nom du gérant</Label>
          <Input id="crm-contact-name" value={contactName} maxLength={limits.contactName} onChange={(e) => setContactName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="crm-best-time">Meilleur moment pour appeler</Label>
          <Input id="crm-best-time" value={bestTime} maxLength={limits.bestTime} placeholder="ex. mardi matin, avant 10 h" onChange={(e) => setBestTime(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="crm-tag">Étiquettes</Label>
        <div className="flex gap-2">
          <Input
            id="crm-tag"
            value={draft}
            maxLength={limits.tag}
            placeholder="ex. à rappeler, sans site"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={addTag}>
            Ajouter
          </Button>
        </div>
        {tagError && (
          <p role="alert" className="text-sm text-destructive">
            {tagError}
          </p>
        )}
        {tags.length > 0 && (
          <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Étiquettes du commerce">
            {tags.map((t) => (
              <li key={t} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
                {t}
                <button
                  type="button"
                  aria-label={`Retirer l'étiquette ${t}`}
                  className="rounded-full outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setTags(tags.filter((x) => x !== t))}
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Enregistrement…" : "Enregistrer le contact"}
        </Button>
        <ResultNote result={result} />
      </div>
    </form>
  );
}
