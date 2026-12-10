"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import {
  addAutopilotTarget,
  deleteAutopilotTarget,
  runAutopilotNow,
  saveAutopilotSettings,
  updateAutopilotTarget,
} from "@/app/(app)/equipe/autopilot-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { AutopilotSettings, AutopilotTarget } from "@/lib/autopilot";
import { MAX_TARGETS } from "@/lib/autopilot";

function Status({ result }: { result: ActionResult | null }) {
  return (
    <p role="status" className={result ? (result.ok ? "text-sm text-emerald-700" : "text-sm text-destructive") : "sr-only"}>
      {result?.message}
    </p>
  );
}

function num(v: string): number {
  return v.trim() === "" ? NaN : Number(v.replace(",", "."));
}

export function AutopilotSettingsForm({ settings }: { settings: AutopilotSettings }) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [runHour, setRunHour] = useState(String(settings.runHour));
  const [cap, setCap] = useState(String(settings.dailyCapUsd));
  const [limit, setLimit] = useState(String(settings.outreachLimit));
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setResult(null);
    start(async () => {
      setResult(await saveAutopilotSettings({ enabled, runHour: num(runHour), dailyCapUsd: num(cap), outreachLimit: num(limit) }));
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-start gap-3">
        <Switch id="autopilot-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={pending} className="mt-0.5" />
        <div>
          <Label htmlFor="autopilot-enabled" className="cursor-pointer font-medium">
            {enabled ? "Autopilote activé" : "Autopilote désactivé"}
          </Label>
          <p className="text-sm text-muted-foreground">
            Lance chaque jour ouvré une chasse et des brouillons SMS. Rien n&apos;est envoyé : tout attend ta validation.
          </p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="autopilot-hour">Heure de lancement (Paris)</Label>
          <Input id="autopilot-hour" type="number" inputMode="numeric" min={6} max={17} step={1} value={runHour} onChange={(e) => setRunHour(e.target.value)} />
          <p className="text-xs text-muted-foreground">De 6 h à 17 h.</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="autopilot-cap">Plafond du jour ($)</Label>
          <Input id="autopilot-cap" type="number" inputMode="decimal" min={0.05} max={5} step={0.01} value={cap} onChange={(e) => setCap(e.target.value)} />
          <p className="text-xs text-muted-foreground">De 0,05 à 5 $. Calculé sur les estimations ; les budgets du jour et du mois restent des limites strictes.</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="autopilot-limit">Brouillons par jour</Label>
          <Input id="autopilot-limit" type="number" inputMode="numeric" min={0} max={20} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} />
          <p className="text-xs text-muted-foreground">De 0 à 20.</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Enregistrement…" : "Enregistrer"}</Button>
        <Status result={result} />
      </div>
    </form>
  );
}

export function AutopilotTargetRow({ target }: { target: AutopilotTarget }) {
  const [places, setPlaces] = useState(String(target.maxPlaces));
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const label = `${target.niche} à ${target.city}`;

  function patch(body: { enabled?: boolean; maxPlaces?: number; generate?: boolean }) {
    setResult(null);
    start(async () => setResult(await updateAutopilotTarget({ id: target.id, ...body })));
  }
  function remove() {
    setResult(null);
    start(async () => {
      const r = await deleteAutopilotTarget(target.id);
      setResult(r);
      if (r.ok) setConfirming(false);
    });
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{label}</p>
        <div className="flex items-center gap-2">
          <Switch id={`t-en-${target.id}`} size="sm" checked={target.enabled} disabled={pending} onCheckedChange={(v) => patch({ enabled: v })} aria-label={`Cible ${label} active`} />
          <Label htmlFor={`t-en-${target.id}`} className="text-xs">{target.enabled ? "Active" : "En pause"}</Label>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={`t-pl-${target.id}`} className="text-xs">Lieux (1 à 20)</Label>
          <div className="flex gap-2">
            <Input id={`t-pl-${target.id}`} type="number" inputMode="numeric" min={1} max={20} step={1} value={places} onChange={(e) => setPlaces(e.target.value)} className="w-20" />
            <Button type="button" size="sm" variant="outline" disabled={pending || Number(places) === target.maxPlaces} onClick={() => patch({ maxPlaces: num(places) })}>
              Appliquer
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2 pb-1">
          <Switch id={`t-gen-${target.id}`} size="sm" checked={target.generate} disabled={pending} onCheckedChange={(v) => patch({ generate: v })} />
          <Label htmlFor={`t-gen-${target.id}`} className="text-xs">Générer les démos</Label>
        </div>
        <div className="ml-auto pb-0.5">
          {confirming ? (
            <span className="flex items-center gap-2">
              <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={remove}>Confirmer</Button>
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Annuler</Button>
            </span>
          ) : (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)} aria-label={`Supprimer la cible ${label}`}>
              Supprimer
            </Button>
          )}
        </div>
      </div>
      <Status result={result} />
    </div>
  );
}

export function AutopilotAddTarget({ count }: { count: number }) {
  const [niche, setNiche] = useState("");
  const [city, setCity] = useState("");
  const [places, setPlaces] = useState("5");
  const [generate, setGenerate] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const full = count >= MAX_TARGETS;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setResult(null);
    start(async () => {
      const r = await addAutopilotTarget({ niche, city, maxPlaces: num(places), generate });
      setResult(r);
      if (r.ok) {
        setNiche("");
        setCity("");
      }
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-dashed p-3">
      <p className="text-sm font-medium">Ajouter une cible ({count}/{MAX_TARGETS})</p>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_6rem]">
        <div className="space-y-1">
          <Label htmlFor="new-niche">Métier</Label>
          <Input id="new-niche" value={niche} onChange={(e) => setNiche(e.target.value)} maxLength={40} placeholder="boulangerie" required disabled={full} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="new-city">Ville</Label>
          <Input id="new-city" value={city} onChange={(e) => setCity(e.target.value)} maxLength={60} placeholder="Lyon" required disabled={full} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="new-places">Lieux</Label>
          <Input id="new-places" type="number" inputMode="numeric" min={1} max={20} step={1} value={places} onChange={(e) => setPlaces(e.target.value)} disabled={full} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Switch id="new-generate" size="sm" checked={generate} onCheckedChange={setGenerate} disabled={full} />
          <Label htmlFor="new-generate" className="text-sm">Générer les démos</Label>
        </div>
        <Button type="submit" size="sm" disabled={pending || full}>{pending ? "Ajout…" : "Ajouter"}</Button>
        {full && <span className="text-xs text-muted-foreground">10 cibles au maximum.</span>}
      </div>
      <Status result={result} />
    </form>
  );
}

export function AutopilotRunNow({ enabled }: { enabled: boolean }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!enabled || pending}
        onClick={() => {
          setResult(null);
          start(async () => setResult(await runAutopilotNow()));
        }}
      >
        {pending ? "Lancement…" : "Lancer maintenant"}
      </Button>
      {!enabled && <span className="text-xs text-muted-foreground">Active l&apos;Autopilote pour pouvoir le lancer.</span>}
      <Status result={result} />
    </div>
  );
}
