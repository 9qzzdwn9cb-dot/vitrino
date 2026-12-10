import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, Phone } from "lucide-react";

import { formatPhone } from "@/components/pipeline/business-card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth";
import { pageTitle } from "@/lib/brand";
import {
  activityLabel,
  commitmentsLabel,
  domainLabel,
  highRiskLabel,
  modificationsLabel,
  reportLabel,
  sortByRisk,
  subscriptionLabel,
  totals,
  totalsLabel,
} from "@/lib/client-overview";
import { getClientOverviews } from "@/lib/client-overview-server";
import { getClients } from "@/lib/clients-server";
import { contactActions } from "@/lib/clients";
import { whatsappLink } from "@/lib/contact-links";
import { PLAN_LABELS } from "@/lib/plan";
import { formatNextWindow, nextSendingWindow } from "@/lib/sending-window";
import { STATUS_LABELS } from "@/lib/status";
import { cn } from "@/lib/utils";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Clients") };
}

export default async function ClientsPage() {
  await requireAdmin();
  const now = new Date();
  const { items: base, dncUnreadable, error } = await getClients(now);
  const { byId, reportMonthLabel } = base.length > 0 ? await getClientOverviews(base, now) : { byId: new Map(), reportMonthLabel: "" };
  const items = sortByRisk(base.flatMap((c) => { const o = byId.get(c.id); return o ? [{ ...c, risk: o.risk, overview: o }] : []; }));
  const sums = totals(items);
  const nextCall = formatNextWindow(nextSendingWindow(now), now).replace(/^Envoi possible/, "Appel possible").replace(/, soit .*$/, " (Paris)");

  return (
    <main className="mx-auto w-full max-w-3xl space-y-4 px-3 py-4 sm:px-4">
      <h1 className="font-heading text-xl font-bold">Clients</h1>
      {items.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {totalsLabel(sums)}
          {sums.highRisk > 0 && <span className="font-medium text-destructive"> · {highRiskLabel(sums.highRisk)}</span>}
        </p>
      )}
      {error && (
        <p role="status" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {error}
        </p>
      )}
      {dncUnreadable && (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          Liste d’opposition illisible : les boutons Appeler et WhatsApp sont masqués par précaution.
        </p>
      )}
      {!error && items.length === 0 && (
        <p role="status" className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          Aucun essai ni client pour l&apos;instant.
        </p>
      )}
      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((c) => {
            const act = contactActions({ phone: c.phone, optedOut: c.optedOut, dncUnreadable, now });
            return (
              <li key={c.id} className="rounded-xl border bg-card p-3 shadow-xs">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link href={`/commerces/${c.id}`} className="min-w-0 break-words font-medium underline-offset-4 hover:underline focus-visible:underline">
                    {c.name}
                  </Link>
                  <Badge variant={c.status === "PAST_DUE" ? "destructive" : "secondary"}>{STATUS_LABELS[c.status]}</Badge>
                  {c.risk.level && (
                    <Badge variant={c.risk.level === "élevé" ? "destructive" : "outline"} className={c.risk.level === "élevé" ? undefined : "border-amber-500/60 text-amber-700 dark:text-amber-400"}>
                      Risque {c.risk.level}
                    </Badge>
                  )}
                  {c.status === "TRIAL" && c.trialDay !== null && <span className="text-xs text-muted-foreground">Essai J+{c.trialDay}</span>}
                  {c.status !== "TRIAL" && <span className="text-xs text-muted-foreground">{PLAN_LABELS[c.plan ?? "ESSENTIEL"]}</span>}
                </div>
                {c.risk.reasons.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{c.risk.reasons.join(" · ")}</p>}
                <dl className="mt-2 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-0.5 text-xs">
                  <dt className="text-muted-foreground">Abonnement</dt>
                  <dd className="min-w-0 break-words">{subscriptionLabel(c.overview.input)}</dd>
                  <dt className="text-muted-foreground">Domaine</dt>
                  <dd className="min-w-0 break-words">{domainLabel(c.overview.input.domain)}</dd>
                  <dt className="text-muted-foreground">Demandes</dt>
                  <dd className="min-w-0 break-words">
                    {modificationsLabel(c.plan, c.overview.input.modifications)} · {commitmentsLabel(c.overview.input.commitments)}
                  </dd>
                  {c.status !== "TRIAL" && (
                    <>
                      <dt className="text-muted-foreground">Bilan</dt>
                      <dd className="min-w-0 break-words">{reportLabel(reportMonthLabel, c.overview.input.reportSent)}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Activité</dt>
                  <dd className="min-w-0 break-words">
                    {c.overview.input.visits30 !== null
                      ? activityLabel({ visits30: c.overview.input.visits30, calls: c.overview.input.clicks?.calls ?? 0, directions: c.overview.input.clicks?.directions ?? 0, bookings: c.overview.input.clicks?.bookings ?? 0, clicks30: c.overview.input.clicks?.clicks30 ?? 0 }) +
                        (c.overview.input.clicks ? "" : " · clics indisponibles")
                      : "Activité indisponible"}
                    <span className="text-muted-foreground"> (30 jours)</span>
                  </dd>
                </dl>
                {c.overview.incomplete && <p className="mt-1 text-xs text-muted-foreground/80">Données incomplètes</p>}
                {c.optedOut ? (
                  <p className="mt-2 text-sm text-destructive">Opposition : ne pas contacter</p>
                ) : (
                  (act.call || act.callLater || act.whatsapp) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {act.call && c.phone && (
                        <a href={`tel:${c.phone}`} className={cn(buttonVariants({ variant: "outline" }), "h-11 px-3 md:h-8")}>
                          <Phone aria-hidden /> Appeler <span className="text-muted-foreground">{formatPhone(c.phone)}</span>
                        </a>
                      )}
                      {act.whatsapp && c.phone && (
                        <a href={whatsappLink(c.phone, "Bonjour,")} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "outline" }), "h-11 px-3 md:h-8")}>
                          WhatsApp
                        </a>
                      )}
                      {act.callLater && <span className="text-xs text-muted-foreground">{nextCall}</span>}
                    </div>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
