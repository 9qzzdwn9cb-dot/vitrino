"use client";

import { useActionState, useState } from "react";

import { addBusiness, searchPlaces, type AddState, type SearchState } from "@/app/(app)/commerces/ajouter/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { safeHttpUrl, type PlaceCandidate } from "@/lib/add-business";

type Props = {
  initialName: string;
  contactRequestId: string | null;
  niches: string[];
};

export function AddBusinessFlow({ initialName, contactRequestId, niches }: Props) {
  const [search, searchAction, searching] = useActionState<SearchState, FormData>(searchPlaces, null);
  const [add, addAction, adding] = useActionState<AddState, FormData>(addBusiness, null);
  const [chosen, setChosen] = useState<PlaceCandidate | null>(null);
  const inbound = contactRequestId !== null;

  return (
    <div className="space-y-6">
      <form action={searchAction} className="space-y-3">
        <h2 className="font-heading text-base font-semibold">1. Trouver la fiche Google</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="name">Nom du commerce</Label>
            <Input id="name" name="name" required minLength={2} maxLength={80} defaultValue={initialName} placeholder="Boulangerie Dupont" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="city">Ville</Label>
            <Input id="city" name="city" required minLength={2} maxLength={60} placeholder="Lyon" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Chaque recherche coûte un appel Apify : lancez-la seulement quand le nom et la ville sont justes.</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={searching}>
            {searching ? "Recherche…" : "Chercher"}
          </Button>
          {search && search.message && (
            <p role="status" className={search.ok ? "text-sm text-muted-foreground" : "text-sm whitespace-pre-line text-destructive"}>
              {search.message}
            </p>
          )}
        </div>
      </form>

      {search && search.candidates.length > 0 && (
        <ul className="space-y-2" aria-label="Fiches trouvées">
          {search.candidates.map((c) => {
            const site = safeHttpUrl(c.website);
            const selected = chosen?.placeId === c.placeId;
            return (
              <li
                key={c.placeId}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm ${selected ? "border-primary ring-1 ring-primary/30" : ""}`}
              >
                <div className="min-w-0">
                  <p className="font-medium">{c.title}</p>
                  {c.address && <p className="text-xs text-muted-foreground">{c.address}</p>}
                  <p className="text-xs text-muted-foreground">
                    {c.category ?? "Catégorie inconnue"}
                    {site && (
                      <>
                        {" · "}
                        <a href={site} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                          site
                        </a>
                      </>
                    )}
                  </p>
                </div>
                <Button type="button" size="sm" variant={selected ? "default" : "outline"} aria-pressed={selected} onClick={() => setChosen(c)}>
                  {selected ? "Choisie" : "Choisir"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {chosen && (
        <form action={addAction} className="space-y-4 border-t pt-4">
          <h2 className="font-heading text-base font-semibold">2. Ajouter « {chosen.title} »</h2>
          <input type="hidden" name="placeId" value={chosen.placeId} />
          {contactRequestId && <input type="hidden" name="contactRequestId" value={contactRequestId} />}
          <div className="space-y-1.5">
            <Label htmlFor="niche">Métier</Label>
            <Input id="niche" name="niche" required minLength={2} maxLength={40} list="niches" placeholder="boulangerie" />
            <datalist id="niches">
              {niches.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <p className="text-sm text-muted-foreground">
            {inbound
              ? "Provenance : il vous a écrit via le formulaire du site. Le SMS mentionnera son message."
              : "Provenance : choisi par vous. Les contrôles du Hunter s'appliquent (liste d'opposition, registre)."}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={adding}>
              {adding ? "Ajout…" : "Ajouter"}
            </Button>
            {add && !add.ok && (
              <p role="status" className="text-sm whitespace-pre-line text-destructive">
                {add.message}
              </p>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
