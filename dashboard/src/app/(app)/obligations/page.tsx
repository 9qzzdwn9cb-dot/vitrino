import type { Metadata } from "next";

import { DoneForm, SettingsForm, UndoButton } from "@/components/obligations/obligation-forms";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import {
  formatDue,
  formatEuros,
  formatLongDate,
  stateLabel,
  vatBasePercent,
  vatGaugeLabel,
  vatPercent,
  VAT_LEVEL_LABEL,
  type ObligationItem,
  type ObligationState,
  type VatLevel,
} from "@/lib/obligations";
import { getObligations } from "@/lib/obligations-server";
import { CommitmentForm } from "@/components/commitments/commitment-form";
import { CommitmentList } from "@/components/commitments/commitment-list";
import { getCommitments } from "@/lib/commitments-server";
import { toRows } from "@/lib/commitments-view";

export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();
  return { title: pageTitle("Obligations") };
}
export const dynamic = "force-dynamic";

const STATE_STYLE: Record<ObligationState, string> = {
  overdue: "bg-destructive/10 text-destructive",
  due_today: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  soon: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  upcoming: "bg-muted text-muted-foreground",
  pending: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
};

const VAT_BAR: Record<VatLevel, string> = {
  ok: "bg-emerald-500",
  watch: "bg-amber-500",
  over_base: "bg-orange-600",
  over_upper: "bg-destructive",
};

function ItemRow({ item, today }: { item: ObligationItem; today: string }) {
  const done = item.state === "done";
  return (
    <li className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm font-medium">{item.title}</p>
          <p className="text-xs text-muted-foreground">
            {item.dueOn ? formatLongDate(item.dueOn) : "Avant la mise en production"}
            {done && item.doneOn ? ` · fait le ${formatLongDate(item.doneOn)}` : ""}
            {done && item.amountCents !== null ? ` · CA déclaré ${formatEuros(item.amountCents)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATE_STYLE[item.state]}`}>
            {stateLabel(item.state)}
            {!done && item.dueOn !== null && <span className="ml-1 font-normal">· {formatDue(item)}</span>}
          </span>
          {item.certainty !== "high" && <Badge variant="outline">à confirmer</Badge>}
        </div>
      </div>
      <p className="break-words text-sm text-muted-foreground">{item.detail}</p>
      <p className="text-xs">
        <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Source officielle
          <span className="sr-only"> : {item.title}</span>
        </a>{" "}
        <span className="text-muted-foreground">· vérifié le {formatLongDate(item.verifiedOn)}</span>
      </p>
      <div className="flex flex-wrap items-start gap-2">
        {done ? (
          <UndoButton kind={item.kind} period={item.period} title={item.title} />
        ) : (
          <DoneForm kind={item.kind} period={item.period} today={today} needsAmount={item.needsAmount} title={item.title} />
        )}
      </div>
    </li>
  );
}

export default async function ObligationsPage() {
  await requireAdmin();
  const [view, commitments] = await Promise.all([getObligations(), getCommitments()]);
  const breaches = commitments ? commitments.items.filter((i) => i.kind === "DATA_BREACH" && i.doneAt === null) : null;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <div>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Obligations</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">Calendrier administratif de la micro-entreprise (heure de Paris)</p>
      </div>

      {!view ? (
        <div role="status" className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          Backend injoignable : calendrier indisponible.
        </div>
      ) : (
        <>
          {view.missing.length > 0 && (
            <div role="status" className="space-y-1 rounded-xl border border-dashed border-amber-500/60 p-3 text-sm">
              <p className="font-medium">Réglages manquants</p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {view.missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="font-heading text-sm font-semibold">
                Franchise de TVA {view.vat.year} — {VAT_LEVEL_LABEL[view.vat.level]}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div
                role="meter"
                aria-label="Chiffre d’affaires de l’année face aux seuils de TVA"
                aria-valuemin={0}
                aria-valuemax={view.vat.upperThresholdCents / 100}
                aria-valuenow={view.vat.revenueCents / 100}
                aria-valuetext={vatGaugeLabel(view.vat)}
                className="relative h-3 overflow-hidden rounded-full bg-muted"
              >
                <div className={`h-full ${VAT_BAR[view.vat.level]}`} style={{ width: `${vatPercent(view.vat)}%` }} />
                <div className="absolute inset-y-0 w-0.5 bg-foreground/60" style={{ left: `${vatBasePercent(view.vat)}%` }} aria-hidden />
              </div>
              <p className="text-sm">{vatGaugeLabel(view.vat)}</p>
              <p className="text-xs text-muted-foreground">{view.vat.note}</p>
            </CardContent>
          </Card>

          <section className="space-y-3" aria-labelledby="ob-list">
            <h2 id="ob-list" className="font-heading text-base font-semibold">
              Échéances
            </h2>
            {view.items.length === 0 ? (
              <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">Aucune échéance à afficher.</p>
            ) : (
              <ul className="space-y-2">
                {view.items.map((item) => (
                  <ItemRow key={`${item.kind}-${item.period}`} item={item} today={view.today} />
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-3" aria-labelledby="ob-breach">
            <h2 id="ob-breach" className="font-heading text-base font-semibold">
              Violation de données
            </h2>
            <p className="text-xs text-muted-foreground">
              Dès la prise de connaissance d’une violation, démarrez le délai de 48 h pour la notifier aux clients concernés.
            </p>
            {breaches === null ? (
              <p role="status" className="text-sm text-muted-foreground">
                Backend injoignable : délais indisponibles.
              </p>
            ) : (
              <CommitmentList rows={toRows(breaches, new Date(), true)} emptyText="Aucune violation ouverte." />
            )}
            <CommitmentForm businessId={null} kinds={["DATA_BREACH"]} triggerLabel="Violation de données" />
          </section>

          <section className="space-y-3" aria-labelledby="ob-settings">
            <h2 id="ob-settings" className="font-heading text-base font-semibold">
              Réglages
            </h2>
            <SettingsForm
              companyCreatedOn={view.settings.companyCreatedOn}
              urssafPeriodicity={view.settings.urssafPeriodicity}
              domainRenewalOn={view.settings.domainRenewalOn}
            />
          </section>
        </>
      )}
    </main>
  );
}
