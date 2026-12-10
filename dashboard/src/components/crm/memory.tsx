"use client";

import { Archive, Bot, Check } from "lucide-react";
import { useState } from "react";

import { addFact, approveFact, archiveFact } from "@/app/(app)/commerces/[id]/crm-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { ResultNote, useRun } from "./use-run";

export type FactView = { id: string; fact: string; category: string; proposed: boolean; fromConcierge: boolean };
export type CategoryOption = { value: string; label: string };

export function FactForm({ businessId, categories, limit }: { businessId: string; categories: CategoryOption[]; limit: number }) {
  const [fact, setFact] = useState("");
  const [category, setCategory] = useState(categories[0].value);
  const { pending, result, run } = useRun();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addFact(businessId, { fact, category }), () => setFact(""));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="fact-category">Catégorie</Label>
          <select
            id="fact-category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            {categories.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fact-text">Fait à retenir</Label>
          <Input id="fact-text" required value={fact} maxLength={limit} placeholder="ex. ferme le lundi, ne veut pas de photos de personnes" onChange={(e) => setFact(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || fact.trim() === ""}>
          {pending ? "Ajout…" : "Ajouter à la mémoire"}
        </Button>
        <ResultNote result={result} />
      </div>
    </form>
  );
}

export function FactList({ businessId, groups }: { businessId: string; groups: { value: string; label: string; facts: FactView[] }[] }) {
  const { pending, result, run } = useRun();
  if (groups.length === 0) return <p className="text-sm text-muted-foreground">Aucun fait enregistré.</p>;
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.value} aria-labelledby={`facts-${g.value}`}>
          <h3 id={`facts-${g.value}`} className="mb-1 text-sm font-medium">
            {g.label}
          </h3>
          <ul className="divide-y text-sm">
            {g.facts.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words">{f.fact}</p>
                  {f.proposed && (
                    <Badge variant="outline" className="mt-1">
                      <Bot className="size-3" aria-hidden /> proposé par le Concierge
                    </Badge>
                  )}
                </div>
                <div className="flex gap-2">
                  {f.proposed && (
                    <Button size="sm" disabled={pending} onClick={() => run(() => approveFact(businessId, f.id))}>
                      <Check className="size-4" /> Valider
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={pending} aria-label={`Archiver : ${f.fact}`} onClick={() => run(() => archiveFact(businessId, f.id))}>
                    <Archive className="size-4" /> Archiver
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <ResultNote result={result} />
    </div>
  );
}
