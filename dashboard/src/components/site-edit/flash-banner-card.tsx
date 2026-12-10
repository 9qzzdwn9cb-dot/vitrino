"use client";

import { useState, useTransition } from "react";

import { saveFlashBanner } from "@/app/(app)/commerces/[id]/extras-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BANNER_KINDS,
  BANNER_KIND_LABELS,
  BANNER_MAX_DAYS,
  BANNER_TEXT_MAX,
  addDays,
  formatDate,
  isValidDate,
  validateBanner,
  type Banner,
  type BannerKind,
} from "@/lib/site-extras";

const SELECT =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

/** Même rendu que le site : bande fine, couleurs à contraste AA. */
const PREVIEW_STYLES: Record<BannerKind, string> = {
  info: "bg-neutral-900 text-white",
  urgent: "bg-red-800 text-white",
  closure: "bg-amber-200 text-amber-950",
};

function statusLine(banner: Banner, today: string): string {
  if (banner.endsOn < today) return `Terminé depuis le ${formatDate(banner.endsOn)} : non affiché.`;
  if (banner.startsOn && banner.startsOn > today) return `Programmé : affiché du ${formatDate(banner.startsOn)} au ${formatDate(banner.endsOn)} inclus.`;
  return `Affiché actuellement, jusqu'au ${formatDate(banner.endsOn)} inclus (minuit, heure de Paris).`;
}

export function FlashBannerCard({
  businessId,
  initial,
  today,
  isV2,
}: {
  businessId: string;
  initial: Banner | null;
  /** Jour de Paris (YYYY-MM-DD), calculé côté serveur. */
  today: string;
  isV2: boolean;
}) {
  const [text, setText] = useState(initial?.text ?? "");
  const [kind, setKind] = useState<BannerKind>(initial?.kind ?? "info");
  const [startsOn, setStartsOn] = useState(initial?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(initial?.endsOn ?? "");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const run = (banner: Banner | null) =>
    startTransition(async () => {
      const res = await saveFlashBanner(businessId, banner && { ...banner, text: banner.text.trim() });
      setResult(res);
      if (res.ok && banner === null) {
        setText("");
        setStartsOn("");
        setEndsOn("");
      }
    });

  if (!isV2) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Passez d&apos;abord le site en v2 (carte « Mise en page ») pour ajouter un bandeau.</p>
        {initial && (
          <>
            <Button variant="outline" disabled={pending} onClick={() => run(null)}>
              Retirer le bandeau
            </Button>
            <div role="status" aria-live="polite">
              {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
            </div>
          </>
        )}
      </div>
    );
  }

  const draft: Banner = { text, kind, startsOn: startsOn === "" ? null : startsOn, endsOn };
  const errors = text === "" && endsOn === "" ? [] : validateBanner(draft, today);
  const complete = text.trim() !== "" && isValidDate(endsOn);
  const maxEnd = addDays(today, BANNER_MAX_DAYS);
  const endMin = startsOn && isValidDate(startsOn) && startsOn > today ? startsOn : today;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Bande d&apos;annonce tout en haut du site (congés, fermeture exceptionnelle, nouveauté). Elle apparaît et disparaît toute seule, à minuit heure de Paris.
      </p>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="banner-text">Texte du bandeau</Label>
          <span className={`text-xs ${text.length > BANNER_TEXT_MAX ? "text-destructive" : "text-muted-foreground"}`} aria-live="polite">
            {text.length}/{BANNER_TEXT_MAX}
          </span>
        </div>
        <Input id="banner-text" value={text} disabled={pending} onChange={(e) => setText(e.target.value)} placeholder="Fermé du 4 au 18 août, réouverture le 19." />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="banner-kind">Type</Label>
          <select id="banner-kind" className={SELECT} value={kind} disabled={pending} onChange={(e) => setKind(e.target.value as BannerKind)}>
            {BANNER_KINDS.map((k) => (
              <option key={k} value={k}>
                {BANNER_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="banner-start">Début (facultatif)</Label>
          <Input id="banner-start" type="date" value={startsOn} disabled={pending} max={maxEnd} onChange={(e) => setStartsOn(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="banner-end">Fin (obligatoire)</Label>
          <Input id="banner-end" type="date" required value={endsOn} disabled={pending} min={endMin} max={maxEnd} onChange={(e) => setEndsOn(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Dates en heure de Paris, fin incluse. Sans début, le bandeau s&apos;affiche tout de suite. Durée maximale : {BANNER_MAX_DAYS} jours.
      </p>

      <div className="space-y-1.5">
        <h3 className="text-sm font-medium">Aperçu du rendu</h3>
        <div role="img" aria-label={`Aperçu du bandeau : ${text || "texte vide"}`} className={`rounded-lg px-4 py-2 text-center text-sm font-medium text-balance ${PREVIEW_STYLES[kind]}`}>
          {text || "Votre texte apparaîtra ici"}
        </div>
        {initial && <p className="text-xs text-muted-foreground">Bandeau en ligne : {statusLine(initial, today)}</p>}
      </div>

      {errors.length > 0 && (
        <ul role="alert" className="list-disc space-y-0.5 pl-5 text-sm text-destructive">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending || !complete || errors.length > 0} onClick={() => run(draft)}>
          {pending ? "Enregistrement…" : "Enregistrer le bandeau"}
        </Button>
        {initial && (
          <Button variant="outline" disabled={pending} onClick={() => run(null)}>
            Retirer le bandeau
          </Button>
        )}
      </div>
      <div role="status" aria-live="polite">
        {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
      </div>
    </div>
  );
}
