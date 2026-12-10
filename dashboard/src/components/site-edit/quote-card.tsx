"use client";

import { Mail, Phone, Plus, Trash2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";

import { saveQuoteModule, saveQuoteNotifyEmail, setQuoteStatus } from "@/app/(app)/commerces/[id]/quote-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { QUOTE_SERVICE_MAX_LENGTH, QUOTE_SERVICES_MAX, QUOTE_STATUS_LABELS, type QuoteStatus } from "@/lib/quote-constants";

/** Demande prête à afficher (date déjà formatée côté serveur, heure de Paris). */
export type QuoteView = {
  id: string;
  date: string;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
  message: string;
  status: QuoteStatus;
  /** État de l'envoi au commerçant, calculé côté serveur (`notifyStatusText`). */
  notifyText: string;
};

type Row = { key: number; value: string };

const mailtoHref = (email: string) => `mailto:${email.replace(/[?&#]/g, encodeURIComponent)}`;
const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, "")}`;

export function QuoteCard({
  businessId,
  isV2,
  enabled: initialEnabled,
  services: initialServices,
  sends,
  available,
  quotes,
  notifyEmail,
  embedded = false,
}: {
  /** Intégré au bloc « Modules » : l'interrupteur est celui du bloc, pas un second. */
  embedded?: boolean;
  businessId: string;
  isV2: boolean;
  enabled: boolean;
  services: string[];
  /** Le formulaire envoie réellement (essai, ou client Premium). */
  sends: boolean;
  /** false : migration 012 non appliquée. */
  available: boolean;
  quotes: QuoteView[];
  /** Adresse de réception réglée (null : aucune). */
  notifyEmail: string | null;
}) {
  const nextKey = useRef(initialServices.length);
  const [enabledState, setEnabled] = useState(initialEnabled);
  const enabled = embedded ? initialEnabled : enabledState;
  const [rows, setRows] = useState<Row[]>(() => initialServices.map((value, key) => ({ key, value })));
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [emailInput, setEmailInput] = useState(notifyEmail ?? "");
  const [emailResult, setEmailResult] = useState<{ ok: boolean; message: string } | null>(null);

  if (!isV2) {
    return (
      <p className="text-sm text-muted-foreground">
        Carte désactivée : passez d&apos;abord le site en v2 (carte « Mise en page ») pour proposer une demande de devis.
      </p>
    );
  }

  const values = rows.map((r) => r.value.trim());
  const errors: string[] = [];
  if (values.some((v) => v === "")) errors.push("Une prestation est vide : remplissez-la ou supprimez-la.");
  if (values.some((v) => v.length > QUOTE_SERVICE_MAX_LENGTH)) errors.push(`Une prestation dépasse ${QUOTE_SERVICE_MAX_LENGTH} caractères.`);
  if (new Set(values).size !== values.length) errors.push("Deux prestations sont identiques.");

  const edit = (next: Row[]) => {
    setResult(null);
    setRows(next);
  };

  const save = () =>
    startTransition(async () => {
      setResult(await saveQuoteModule(businessId, { enabled, services: values }));
    });

  const saveEmail = () =>
    startTransition(async () => {
      setEmailResult(await saveQuoteNotifyEmail(businessId, emailInput));
    });

  const change = (id: string, status: QuoteStatus) =>
    startTransition(async () => {
      setResult(await setQuoteStatus(businessId, id, status));
    });

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Formulaire « Demander un devis » sur le site. Les demandes arrivent ici ; le commerçant les reçoit aussi par e-mail si une adresse de réception est réglée ci-dessous.
      </p>

      {!sends && (
        <p role="status" className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          Le formulaire n&apos;envoie rien pour ce commerce (démo ou formule Essentiel) : il s&apos;affiche en aperçu sur une démo et est masqué en Essentiel.
        </p>
      )}

      {!embedded && (
      <div className="flex items-center gap-3">
        <Switch
          id="quote-enabled"
          checked={enabled}
          disabled={pending}
          onCheckedChange={(checked) => {
            setResult(null);
            setEnabled(checked);
          }}
        />
        <Label htmlFor="quote-enabled">{enabled ? "Formulaire actif sur le site" : "Formulaire retiré du site"}</Label>
      </div>
      )}

      <fieldset className="space-y-3" disabled={pending || (!embedded && !enabled)}>
        <legend className="text-sm font-medium">
          Prestations proposées dans la liste ({rows.length}/{QUOTE_SERVICES_MAX})
        </legend>
        <p className="text-xs text-muted-foreground">Facultatif. Sans prestation, le champ n&apos;apparaît pas ; l&apos;option « Autre / je ne sais pas » est toujours proposée.</p>
        {rows.length > 0 && (
          <ul className="space-y-2">
            {rows.map((row, i) => (
              <li key={row.key} className="flex items-center gap-2">
                <Label htmlFor={`quote-service-${row.key}`} className="sr-only">
                  Prestation {i + 1}
                </Label>
                <Input
                  id={`quote-service-${row.key}`}
                  value={row.value}
                  maxLength={QUOTE_SERVICE_MAX_LENGTH + 20}
                  onChange={(e) => edit(rows.map((r) => (r.key === row.key ? { ...r, value: e.target.value } : r)))}
                />
                <Button size="icon-sm" variant="outline" aria-label={`Supprimer la prestation ${i + 1}`} onClick={() => edit(rows.filter((r) => r.key !== row.key))}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button size="sm" variant="outline" disabled={rows.length >= QUOTE_SERVICES_MAX} onClick={() => edit([...rows, { key: nextKey.current++, value: "" }])}>
          <Plus /> Ajouter une prestation
        </Button>
      </fieldset>

      {errors.length > 0 && (
        <ul role="alert" className="list-disc space-y-0.5 pl-5 text-sm text-destructive">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={pending || errors.length > 0} onClick={save}>
          {pending ? "Enregistrement…" : "Enregistrer"}
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
      </div>

      <section aria-label="E-mail de réception" className="space-y-2 border-t pt-4">
        <Label htmlFor="quote-notify-email">E-mail de réception des devis</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="quote-notify-email"
            type="email"
            inputMode="email"
            autoComplete="off"
            maxLength={254}
            className="min-w-0 flex-1 basis-60"
            aria-describedby="quote-notify-help"
            value={emailInput}
            disabled={pending}
            onChange={(e) => {
              setEmailResult(null);
              setEmailInput(e.target.value);
            }}
          />
          <Button variant="outline" disabled={pending} onClick={saveEmail}>
            Enregistrer
          </Button>
        </div>
        <p id="quote-notify-help" className="text-xs text-muted-foreground">
          Adresse donnée par le commerçant. Chaque nouvelle demande lui est envoyée par e-mail. Vide : aucun envoi, vous recevez seulement la notification.
        </p>
        <div role="status" aria-live="polite">
          {emailResult && <p className={emailResult.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{emailResult.message}</p>}
        </div>
      </section>

      <section id="devis" aria-label="Demandes reçues" className="scroll-mt-20 space-y-3 border-t pt-4">
        <h3 className="text-sm font-semibold">Demandes reçues ({quotes.length})</h3>
        {!available ? (
          <p className="text-sm text-muted-foreground">Appliquez la migration 012 dans Supabase pour recevoir les demandes.</p>
        ) : quotes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune demande pour l&apos;instant.</p>
        ) : (
          <ul className="space-y-3">
            {quotes.map((q) => (
              <li key={q.id} className="space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{q.name}</span>
                  <Badge variant={q.status === "NEW" ? "default" : "secondary"}>{QUOTE_STATUS_LABELS[q.status]}</Badge>
                  <span className="text-xs text-muted-foreground">{q.date}</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {q.phone && (
                    <a href={telHref(q.phone)} className="inline-flex min-h-8 items-center gap-1 underline underline-offset-4">
                      <Phone className="size-3.5" aria-hidden /> {q.phone}
                    </a>
                  )}
                  {q.email && (
                    <a href={mailtoHref(q.email)} className="inline-flex min-h-8 items-center gap-1 break-all underline underline-offset-4">
                      <Mail className="size-3.5" aria-hidden /> {q.email}
                    </a>
                  )}
                </div>
                {q.service && <p className="text-sm text-muted-foreground">Prestation : {q.service}</p>}
                <p className="whitespace-pre-wrap break-words text-sm">{q.message}</p>
                <p className="text-xs text-muted-foreground">{q.notifyText}</p>
                <div className="flex flex-wrap gap-2">
                  {q.status !== "HANDLED" && (
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => change(q.id, "HANDLED")}>
                      Traitée
                    </Button>
                  )}
                  {q.status !== "SPAM" && (
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => change(q.id, "SPAM")}>
                      Spam
                    </Button>
                  )}
                  {q.status !== "NEW" && (
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => change(q.id, "NEW")}>
                      Remettre en nouvelle
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
