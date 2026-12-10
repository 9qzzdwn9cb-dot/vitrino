"use client";

import { useActionState } from "react";

import { startHunt, type MissionState } from "@/app/(app)/missions/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function HuntForm() {
  const [state, action, pending] = useActionState<MissionState, FormData>(startHunt, null);

  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_8rem]">
        <div className="space-y-1.5">
          <Label htmlFor="niche">Métier</Label>
          <Input id="niche" name="niche" required minLength={2} maxLength={40} placeholder="boulangerie" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="city">Ville</Label>
          <Input id="city" name="city" required minLength={2} maxLength={60} placeholder="Lyon" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="max_places">Lieux</Label>
          <Input id="max_places" name="max_places" type="number" min={1} max={50} defaultValue={10} required />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="generate" className="size-4 accent-foreground" />
        Générer directement le site des commerces retenus (Copywriter)
      </label>
      <p className="text-xs text-muted-foreground">
        Coût estimé : ~1,3 centime par lieu (+0,6 centime par site généré). Le backend refuse toute mission qui
        dépasserait le budget du jour.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Lancement…" : "Lancer la mission"}
        </Button>
        {state && (
          <p role="status" className={state.ok ? "text-sm text-emerald-700" : "text-sm whitespace-pre-line text-destructive"}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
