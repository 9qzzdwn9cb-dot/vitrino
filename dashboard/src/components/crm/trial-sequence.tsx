"use client";

import { Check } from "lucide-react";
import { useState } from "react";

import { markTrialStepSent } from "@/app/(app)/commerces/[id]/crm-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { whatsappLink } from "@/lib/contact-links";
import type { Step, StepState } from "@/lib/trial-sequence";

import { CopyButton } from "./copy-button";
import { ResultNote, useRun } from "./use-run";

export type SequenceStepView = {
  step: Step;
  day: number;
  title: string;
  text: string;
  state: StepState;
  /** Date d'envoi (déjà formatée) pour une étape envoyée. */
  sentAbs: string | null;
  missingPaymentLink: boolean;
};

/** WhatsApp : mobiles français seulement (+336 / +337), un fixe n'a en général pas WhatsApp. */
const MOBILE_FR = /^\+33[67]\d{8}$/;

function StepBody({ businessId, view, phone, trackingAvailable }: { businessId: string; view: SequenceStepView; phone: string | null; trackingAvailable: boolean }) {
  const [text, setText] = useState(view.text);
  const { pending, result, run } = useRun();
  const id = `seq-${view.step}`;
  const canOpen = !!phone && MOBILE_FR.test(phone);
  const sent = view.state === "sent";
  return (
    <div className="space-y-3">
      {view.missingPaymentLink && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-2 text-xs">
          Lien de paiement à venir : ajoutez-le à la main si besoin.
        </p>
      )}
      <label htmlFor={id} className="sr-only">
        Texte de l&apos;étape {view.step}
      </label>
      <Textarea id={id} value={text} onChange={(e) => setText(e.target.value)} rows={10} maxLength={4000} className="text-base sm:text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text={text} />
        {canOpen ? (
          <a
            href={whatsappLink(phone, text)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-7 items-center rounded-lg border bg-background px-2.5 text-[0.8rem] font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Ouvrir WhatsApp
          </a>
        ) : (
          <span className="text-xs text-muted-foreground">WhatsApp indisponible : numéro absent ou non international.</span>
        )}
        {!sent && (
          <Button type="button" size="sm" disabled={pending || !trackingAvailable || text.trim() === ""} onClick={() => run(() => markTrialStepSent(businessId, view.step, text))}>
            Marquer envoyé
          </Button>
        )}
      </div>
      <ResultNote result={result} />
    </div>
  );
}

export function TrialSequence({ businessId, phone, steps, trackingAvailable }: { businessId: string; phone: string | null; steps: SequenceStepView[]; trackingAvailable: boolean }) {
  return (
    <div className="space-y-3">
      {!trackingAvailable && (
        <p role="status" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          Suivi des envois indisponible (migration 016 non appliquée).
        </p>
      )}
      <ol className="space-y-2">
        {steps.map((view) => {
          const open = view.state === "today" || view.state === "late";
          return (
            <li key={view.step} className={`rounded-xl border ${view.state === "today" ? "border-primary/60 bg-primary/5" : "bg-card"}`}>
              <details open={open} className="group">
                <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-2 rounded-xl p-3 text-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  {view.state === "sent" && <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />}
                  <span className="font-medium">
                    {view.step} · {view.title}
                  </span>
                  {view.state === "today" && <Badge>Aujourd&apos;hui</Badge>}
                  {view.state === "late" && <Badge variant="destructive">En retard</Badge>}
                  {view.state === "sent" && <span className="text-xs text-muted-foreground">Envoyé le {view.sentAbs}</span>}
                  {view.state === "future" && <span className="text-xs text-muted-foreground">Jour {view.day}</span>}
                </summary>
                <div className="border-t p-3">
                  <StepBody businessId={businessId} view={view} phone={phone} trackingAvailable={trackingAvailable} />
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
