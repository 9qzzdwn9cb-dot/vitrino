"use client";

import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";

import { setModule } from "@/app/(app)/commerces/[id]/modules-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  MODULE_STATUS_LABELS,
  canToggle,
  isHttpsUrl,
  statusTone,
  type ModuleKey,
  type ModuleView,
} from "@/lib/modules";
import { buildReviewsParams, isGoogleReviewUrl, REVIEWS_INTRO_MAX, REVIEWS_TITLE_MAX } from "@/lib/reviews-page";

const SELECT =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

const TONE_CLASS = {
  good: "bg-emerald-600 text-white",
  neutral: "bg-muted text-foreground",
  warn: "bg-amber-200 text-amber-950",
} as const;

type Result = { ok: boolean; message: string } | null;

/** Interrupteur accessible, cible tactile de 44 px minimum. */
function ModuleSwitch({ label, checked, disabled, onToggle }: { label: string; checked: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-10 items-center rounded-full border border-transparent motion-safe:transition-colors ${checked ? "bg-primary" : "bg-input"}`}
      >
        <span className={`block size-5 rounded-full bg-background shadow motion-safe:transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
      </span>
    </button>
  );
}

function BookingEditor({ view, businessId, onResult }: { view: ModuleView; businessId: string; onResult: (r: Result) => void }) {
  const stored = typeof view.params.url === "string" ? view.params.url : "";
  const known = typeof view.params.knownUrl === "string" ? view.params.knownUrl : "";
  const [url, setUrl] = useState(stored || known);
  const [pending, startTransition] = useTransition();
  const valid = isHttpsUrl(url);
  const id = `booking-url-${businessId}`;

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={id}>Lien de réservation (https)</Label>
        <Input id={id} type="url" inputMode="url" value={url} disabled={pending} placeholder="https://www.planity.com/…" onChange={(e) => { onResult(null); setUrl(e.target.value); }} />
        {known && !stored && <p className="text-xs text-muted-foreground">Lien détecté sur la fiche du commerce, pré-rempli.</p>}
      </div>
      {url !== "" && !valid && (
        <p role="alert" className="text-sm text-destructive">
          Le lien doit commencer par https:// et être une adresse valide.
        </p>
      )}
      <Button
        disabled={pending || !valid}
        onClick={() => startTransition(async () => onResult(await setModule(businessId, "booking_button", { enabled: true, params: { url: url.trim() } })))}
      >
        {pending ? "Enregistrement…" : view.enabled ? "Enregistrer" : "Enregistrer et activer"}
      </Button>
    </div>
  );
}

function ReviewsEditor({ view, businessId, onResult }: { view: ModuleView; businessId: string; onResult: (r: Result) => void }) {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const known = str(view.params.knownUrl);
  const [title, setTitle] = useState(str(view.params.title));
  const [intro, setIntro] = useState(str(view.params.intro));
  const [url, setUrl] = useState(str(view.params.googleReviewUrl) || known);
  const [pending, startTransition] = useTransition();
  const urlValid = isGoogleReviewUrl(url.trim());
  const id = `reviews-${businessId}`;
  const change = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    onResult(null);
    set(e.target.value);
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        La page invite tous les clients de la même façon à laisser un avis Google : pas de tri selon leur satisfaction, pas de contrepartie.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-title`}>Titre</Label>
        <Input id={`${id}-title`} value={title} maxLength={REVIEWS_TITLE_MAX} disabled={pending} placeholder="Votre avis compte" onChange={change(setTitle)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-intro`}>Texte d&apos;accroche (facultatif)</Label>
        <Textarea id={`${id}-intro`} value={intro} maxLength={REVIEWS_INTRO_MAX} rows={3} disabled={pending} onChange={change(setIntro)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-url`}>Lien d&apos;avis Google (https)</Label>
        <Input id={`${id}-url`} type="url" inputMode="url" value={url} disabled={pending} placeholder="https://g.page/r/…/review" aria-invalid={url !== "" && !urlValid} onChange={change(setUrl)} />
        {known && !str(view.params.googleReviewUrl) && url === known && <p className="text-xs text-muted-foreground">Lien déduit de la fiche Google du commerce, pré-rempli.</p>}
      </div>
      {url !== "" && !urlValid && (
        <p role="alert" className="text-sm text-destructive">
          Lien invalide : https://search.google.com/local/writereview?placeid=… ou https://g.page/r/…
        </p>
      )}
      <Button
        disabled={pending || !urlValid}
        onClick={() => startTransition(async () => onResult(await setModule(businessId, "reviews_page", { enabled: true, params: buildReviewsParams({ title, intro, googleReviewUrl: url }) })))}
      >
        {pending ? "Enregistrement…" : view.enabled ? "Enregistrer" : "Enregistrer et activer"}
      </Button>
      {view.enabled && (
        <p>
          <Link href={`/commerces/${businessId}/affiche-avis`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Affiche à imprimer
          </Link>
        </p>
      )}
    </div>
  );
}

function VariantEditor({ view, businessId, section, onResult }: { view: ModuleView; businessId: string; section: "gallery" | "testimonials"; onResult: (r: Result) => void }) {
  const variants = Array.isArray(view.params.variants) ? view.params.variants.filter((v): v is string => typeof v === "string") : [];
  const current = typeof view.params.variant === "string" ? view.params.variant : (variants[0] ?? "");
  const [variant, setVariant] = useState(current);
  const [pending, startTransition] = useTransition();
  const id = `variant-${section}-${businessId}`;
  const count = section === "gallery" ? view.params.photoCount : view.params.reviewCount;

  if (variants.length === 0) return <p className="text-sm text-muted-foreground">Aucune variante proposée pour l&apos;instant.</p>;

  return (
    <div className="space-y-3">
      {typeof count === "number" && (
        <p className="text-sm text-muted-foreground">
          {count} {section === "gallery" ? "photo" : "avis"}
          {count > 1 ? "s" : ""} disponible{count > 1 ? "s" : ""}.
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={id}>Variante</Label>
        <select id={id} className={SELECT} value={variant} disabled={pending} onChange={(e) => { onResult(null); setVariant(e.target.value); }}>
          {variants.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <Button disabled={pending || variant === ""} onClick={() => startTransition(async () => onResult(await setModule(businessId, section, { enabled: true, params: { variant } })))}>
        {pending ? "Enregistrement…" : view.enabled ? "Enregistrer" : "Enregistrer et activer"}
      </Button>
    </div>
  );
}

function ModuleRow({ view, businessId, editor }: { view: ModuleView; businessId: string; editor: ReactNode }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result>(null);
  const toggleable = canToggle(view);
  const tone = statusTone(view.status);

  let settings: ReactNode = editor ?? null;
  if (!settings && view.settable) {
    if (view.key === "booking_button") settings = <BookingEditor key={JSON.stringify(view.params)} view={view} businessId={businessId} onResult={setResult} />;
    else if (view.key === "reviews_page") settings = <ReviewsEditor key={JSON.stringify(view.params)} view={view} businessId={businessId} onResult={setResult} />;
    else if (view.key === "gallery" || view.key === "testimonials") settings = <VariantEditor key={JSON.stringify(view.params)} view={view} businessId={businessId} section={view.key} onResult={setResult} />;
  }

  const toggle = () =>
    startTransition(async () => {
      setResult(null);
      setResult(await setModule(businessId, view.key, { enabled: !view.enabled }));
    });

  return (
    <li id={view.key === "quote_request" ? "devis" : undefined} className="space-y-2 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{view.label}</h3>
            <Badge className={TONE_CLASS[tone]}>{MODULE_STATUS_LABELS[view.status]}</Badge>
          </div>
          {view.message && <p className="text-sm text-muted-foreground">{view.message}</p>}
          {view.requires.length > 0 && <p className="text-xs text-muted-foreground">Prérequis : {view.requires.join(", ")}</p>}
        </div>
        <ModuleSwitch label={view.label} checked={view.enabled} disabled={pending || !toggleable} onToggle={toggle} />
      </div>
      <div role="status" aria-live="polite">
        {pending ? (
          <p className="text-xs text-muted-foreground">Enregistrement…</p>
        ) : (
          result && <p className={result.ok ? "text-sm text-emerald-600 dark:text-emerald-400" : "text-sm text-destructive"}>{result.message}</p>
        )}
      </div>
      {settings && (
        <details className="rounded-lg border p-3">
          <summary className="min-h-11 cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Réglages</summary>
          <div className="pt-2">{settings}</div>
        </details>
      )}
    </li>
  );
}

export type ModulesState = { ok: true; modules: ModuleView[] } | { ok: false; message: string };

/** Bloc « Modules » : liste des modules d'un site, interrupteur et réglages. `editors` = éditeurs existants. */
export function ModulesCard({ businessId, state, editors }: { businessId: string; state: ModulesState; editors: Partial<Record<ModuleKey, ReactNode>> }) {
  if (!state.ok) {
    return (
      <p role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
        Modules indisponibles : {state.message}
      </p>
    );
  }
  return (
    <ul className="divide-y">
      {state.modules.map((view) => (
        <ModuleRow key={view.key} view={view} businessId={businessId} editor={editors[view.key]} />
      ))}
    </ul>
  );
}
