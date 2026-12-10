"use client";

import { AlertTriangle, MessageSquareText, Send, ShieldCheck, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useImperativeHandle, useRef, useState, useTransition, type Ref } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { approveDraft, markSent, rejectDraft, updateDraftBody } from "@/app/(app)/messages/actions";
import { SaveAsRule } from "@/components/agents/save-as-rule";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { smsLink } from "@/lib/contact-links";
import { composeMessage, firstInvalidChar, MAX_SEGMENTS, MAX_SEPTETS, septets, smsSegments } from "@/lib/sms";

export type DraftView = {
  taskId: string;
  status: "PENDING_APPROVAL" | "APPROVED";
  businessId: string;
  businessName: string;
  city: string | null;
  to: string;
  toDisplay: string;
  body: string;
  message: string;
  demoUrl: string;
  footer: string;
  /** Raison pour laquelle aucun SMS n'est possible (fixe, SIRET à vérifier), ou null. */
  blockReason: string | null;
  /** Fenêtre d'envoi ouverte (lun-ven 9h-19h Paris, hors fériés), calculée côté serveur. */
  sendingWindow: boolean;
  /** Texte « Envoi possible … » quand la fenêtre est fermée. */
  nextWindowLabel: string | null;
  /** Data-URL du QR code du lien SMS (calculé côté serveur), ou null. */
  qrSrc: string | null;
  /** Accents manquants signalés par le backend (vide si aucun). */
  accentWarnings: string[];
  /** Le texte a déjà été modifié par le fondateur (payload.edited). */
  edited: boolean;
  /** Score de vendabilité 0-100 du commerce (null si inconnu). */
  score: number | null;
  /** Alertes de pré-contrôle du site (héros sans photo, aucun tarif, aucun avis…). */
  alerts: string[];
};

/** Commandes exposées à la file « À relire » (navigation clavier). */
export type DraftHandle = {
  approve: () => Promise<ActionResult>;
  /** Ouvre la confirmation de rejet. */
  requestReject: () => void;
  isConfirmingReject: () => boolean;
  confirmReject: () => Promise<ActionResult>;
  cancelReject: () => void;
  focusText: () => void;
};

export function DraftCard({
  draft,
  handleRef,
  onEditedChange,
}: {
  draft: DraftView;
  handleRef?: Ref<DraftHandle>;
  /** Signale à la file si le texte a une modification non enregistrée. */
  onEditedChange?: (taskId: string, edited: boolean) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [body, setBody] = useState(draft.body);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [confirmReject, setConfirmReject] = useState(false);
  const [opened, setOpened] = useState(false);

  // Le serveur a recomposé le message (enregistrement) : resynchroniser sans perdre le message de résultat.
  const [serverBody, setServerBody] = useState(draft.body);
  if (draft.body !== serverBody) {
    setServerBody(draft.body);
    setBody(draft.body);
  }

  const run = (action: () => Promise<ActionResult>) => startTransition(async () => setResult(await action()));
  const isPending = draft.status === "PENDING_APPROVAL";
  const composed = composeMessage(body, draft.demoUrl, draft.footer);
  const invalidChar = firstInvalidChar(composed);
  const segments = smsSegments(composed);
  const tooLong = segments > MAX_SEGMENTS;
  const invalid = tooLong || invalidChar !== null;
  const shown = isPending ? composed : draft.message;
  const edited = body.trim() !== draft.body.trim();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef(false);
  useEffect(() => {
    onEditedChange?.(draft.taskId, edited);
    return () => onEditedChange?.(draft.taskId, false);
  }, [onEditedChange, draft.taskId, edited]);
  const live = useRef({ edited, invalid, blocked: draft.blockReason, pending });
  useEffect(() => {
    confirmRef.current = confirmReject;
    live.current = { edited, invalid, blocked: draft.blockReason, pending };
  });

  const track = async (action: () => Promise<ActionResult>): Promise<ActionResult> => {
    const res = await action();
    setResult(res);
    return res;
  };

  useImperativeHandle(handleRef, () => ({
    approve: async () => {
      const l = live.current;
      const fail = (message: string): ActionResult => {
        setResult({ ok: false, message });
        return { ok: false, message };
      };
      if (!isPending) return fail("Ce message est déjà approuvé.");
      if (l.blocked) return fail(`Impossible d'approuver : ${l.blocked}`);
      if (l.edited) return fail("Texte modifié : enregistrez-le avant d'approuver.");
      if (l.invalid) return fail("Message invalide : corrigez le texte.");
      if (l.pending) return fail("Action en cours, patientez.");
      return track(() => approveDraft(draft.taskId));
    },
    requestReject: () => setConfirmReject(true),
    isConfirmingReject: () => confirmRef.current,
    confirmReject: () => {
      setConfirmReject(false);
      return track(() => rejectDraft(draft.taskId));
    },
    cancelReject: () => setConfirmReject(false),
    focusText: () => textRef.current?.focus(),
  }));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle className="font-heading text-base">
            <Link href={`/commerces/${draft.businessId}`} className="hover:underline">
              {draft.businessName}
            </Link>
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {draft.city ? `${draft.city} · ` : ""}SMS au {draft.toDisplay}
          </p>
        </div>
        <Badge variant={isPending ? "outline" : "default"} className="gap-1">
          {isPending ? <MessageSquareText className="size-3" /> : <ShieldCheck className="size-3" />}
          {isPending ? "À relire" : "Approuvé, à envoyer"}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {isPending && (draft.score !== null || draft.alerts.length > 0) && (
          <ul className="flex flex-wrap items-center gap-1.5" aria-label="Contrôles du site">
            {draft.score !== null && (
              <li>
                <Badge variant="secondary">Score {draft.score}</Badge>
              </li>
            )}
            {draft.alerts.map((alert) => (
              <li key={alert}>
                <Badge variant="outline" className="gap-1 border-amber-500/60 bg-amber-500/10">
                  <AlertTriangle className="size-3" aria-hidden="true" />
                  {alert}
                </Badge>
              </li>
            ))}
          </ul>
        )}

        {draft.accentWarnings.length > 0 && (
          <p role="note" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              <span className="font-medium">À relire : accents manquants</span> — {draft.accentWarnings.join(", ")}
            </span>
          </p>
        )}

        {isPending && (
          <div className="space-y-1.5">
            <label htmlFor={`body-${draft.taskId}`} className="text-sm font-medium">
              Texte rédigé par l&apos;Outreach (modifiable)
            </label>
            <Textarea
              id={`body-${draft.taskId}`}
              ref={textRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={4}
            />
            <p className={`text-xs ${invalid ? "font-medium text-destructive" : "text-muted-foreground"}`} role="status">
              {segments} SMS ({septets(composed)} / {MAX_SEPTETS} caractères)
              {tooLong ? ` : trop long, ${MAX_SEGMENTS} SMS maximum.` : ""}
              {invalidChar !== null ? ` Caractère non autorisé dans un SMS standard : ${invalidChar}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">
              Les lettres â ê î ô û ç sont remplacées automatiquement. Le lien de la démo, la signature et « STOP » sont ajoutés automatiquement.
            </p>
          </div>
        )}

        <div className="rounded-lg bg-muted p-3 text-sm">
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            {isPending ? "Aperçu du message tel qu'il partira" : "Message à envoyer"} ({septets(shown)} caractères · {smsSegments(shown)} SMS)
          </p>
          <p className="whitespace-pre-wrap">{shown}</p>
        </div>

        {draft.blockReason && (
          <p role="alert" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            {draft.blockReason}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {draft.blockReason ? null : isPending ? (
            <>
              {edited ? (
                <Button size="sm" disabled={pending || invalid} onClick={() => run(() => updateDraftBody(draft.taskId, body))}>
                  Enregistrer le texte
                </Button>
              ) : (
                <Button size="sm" disabled={pending || invalid} onClick={() => run(() => approveDraft(draft.taskId))}>
                  <ShieldCheck className="size-4" /> Approuver
                </Button>
              )}
            </>
          ) : (
            <>
              {draft.sendingWindow ? (
                <a
                  href={smsLink(draft.to, draft.message)}
                  onClick={() => setOpened(true)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-[0.8rem] font-medium text-primary-foreground hover:bg-primary/80"
                >
                  <Send className="size-3.5" /> Ouvrir dans Messages (SMS)
                </a>
              ) : (
                <p role="status" className="basis-full text-sm font-medium">
                  {draft.nextWindowLabel ?? "Envoi possible en semaine de 9h à 19h (Paris)"}
                </p>
              )}
              <Button size="sm" variant={opened ? "default" : "outline"} disabled={pending} onClick={() => run(() => markSent(draft.taskId, "SMS"))}>
                J&apos;ai envoyé le SMS
              </Button>
            </>
          )}
          {confirmReject ? (
            <>
              <Button size="sm" variant="destructive" disabled={pending} onClick={() => run(() => rejectDraft(draft.taskId))}>
                Oui, rejeter
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmReject(false)}>
                Annuler
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirmReject(true)}>
              <Trash2 className="size-4" /> Rejeter
            </Button>
          )}
        </div>
        {!isPending && draft.sendingWindow && !draft.blockReason && draft.qrSrc && (
          <figure className="hidden md:block">
            {/* eslint-disable-next-line @next/next/no-img-element -- data-URL SVG produit par notre code */}
            <img
              src={draft.qrSrc}
              width={240}
              height={240}
              alt="QR code : scannez avec votre téléphone pour ouvrir le SMS pré-rempli"
              className="rounded-md border"
            />
            <figcaption className="mt-1 text-xs text-muted-foreground">Scannez avec l&apos;appareil photo de votre téléphone</figcaption>
          </figure>
        )}
        {!isPending && (
          <p className="text-xs text-muted-foreground">
            Sur ordinateur, le lien ouvre l&apos;app Messages si votre iPhone est relié ; sinon copiez le texte. Envoyez de
            préférence en semaine entre 9 h et 19 h, puis cliquez « J&apos;ai envoyé le SMS ».
          </p>
        )}
        {isPending && (edited || draft.edited) && !draft.blockReason && <SaveAsRule agentName="OUTREACH" />}
        {result && (
          <p role="status" className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>
            {result.message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
