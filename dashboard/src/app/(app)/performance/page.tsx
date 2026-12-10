import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAdmin } from "@/lib/auth";
import { pageTitle } from "@/lib/brand";
import { summarize, type HealthLevel, type Period, type StatRow } from "@/lib/performance";
import { getPerformance } from "@/lib/performance-server";

export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();
  return { title: pageTitle("Performance") };
}
export const dynamic = "force-dynamic";

const PERIODS = [
  { param: "30j", period: "30d", label: "30 jours" },
  { param: "90j", period: "90d", label: "90 jours" },
  { param: "tout", period: "all", label: "Tout" },
] as const satisfies readonly { param: string; period: Period; label: string }[];
const paramSchema = z.enum(["30j", "90j", "tout"]).catch("90j");

const LEVEL_STYLE: Record<HealthLevel, string> = {
  critique: "bg-destructive/10 text-destructive",
  "à vérifier": "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  risque: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
};

const pct = (r: number | null) => (r === null ? "—" : `${Math.round(r * 100)} %`);
function hours(h: number | null): string {
  if (h === null) return "—";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h * 10) / 10} h`.replace(".", ",");
  return `${Math.round(h / 24)} j`;
}

function StatTable({ title, first, rows }: { title: string; first: string; rows: StatRow[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[34rem] text-left text-sm">
        <caption className="px-3 py-2 text-left font-heading text-sm font-semibold">{title}</caption>
        <thead className="border-y bg-muted/40 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-1.5 font-medium">{first}</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Envoyés</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">En attente</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Réponses</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">STOP / refus</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Essais</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b last:border-b-0">
              <th scope="row" className="px-3 py-1.5 font-medium">
                {r.key}
                {!r.enough && <span className="block text-xs font-normal text-muted-foreground">trop peu d’envois</span>}
              </th>
              <td className="px-2 py-1.5 text-right tabular-nums">{r.sent}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{r.pending}</td>
              {r.enough ? (
                <>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.replied} ({pct(r.replyRate)})</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.stopped} ({pct(r.stopRate)})</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.trials} ({pct(r.trialRate)})</td>
                </>
              ) : (
                <>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.replied}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.stopped}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.trials}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function PerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin();
  const raw = (await searchParams).periode;
  const param = paramSchema.parse(Array.isArray(raw) ? raw[0] : raw);
  const current = PERIODS.find((p) => p.param === param) ?? PERIODS[1];
  const now = new Date();
  const data = await getPerformance(now);
  const summary = summarize(data.sends, now, current.period);
  const t = summary.total;

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <div>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Performance</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">SMS de premier contact et santé des sites (heure de Paris, lecture seule)</p>
      </div>

      {data.error ? (
        <div role="status" className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">Lecture impossible</p>
          <p>{data.error}</p>
        </div>
      ) : (
        <>
          <section className="space-y-3" aria-labelledby="perf-sms">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="perf-sms" className="font-heading text-base font-semibold">SMS de premier contact</h2>
              <nav aria-label="Période" className="flex gap-1">
                {PERIODS.map((p) => (
                  <Link
                    key={p.param}
                    href={`/performance?periode=${p.param}`}
                    aria-current={p.param === current.param ? "page" : undefined}
                    className={`inline-flex min-h-9 items-center rounded-lg border px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
                      p.param === current.param ? "bg-primary text-primary-foreground" : "hover:bg-muted"
                    }`}
                  >
                    {p.label}
                  </Link>
                ))}
              </nav>
            </div>

            {t.sent === 0 ? (
              <div role="status" className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                Aucun SMS envoyé sur la période
              </div>
            ) : (
              <>
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="font-heading text-sm font-semibold">Résumé ({current.label})</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                      <div><dt className="text-xs text-muted-foreground">Envoyés</dt><dd className="text-lg font-semibold tabular-nums">{t.sent}</dd></div>
                      <div><dt className="text-xs text-muted-foreground">En attente de réponse</dt><dd className="text-lg font-semibold tabular-nums">{t.pending}</dd></div>
                      <div><dt className="text-xs text-muted-foreground">Réponses</dt><dd className="text-lg font-semibold tabular-nums">{t.enough ? pct(t.replyRate) : `${t.replied} sur ${t.decided}`}</dd></div>
                      <div><dt className="text-xs text-muted-foreground">STOP / refus</dt><dd className="text-lg font-semibold tabular-nums">{t.enough ? pct(t.stopRate) : `${t.stopped} sur ${t.decided}`}</dd></div>
                      <div><dt className="text-xs text-muted-foreground">Essais</dt><dd className="text-lg font-semibold tabular-nums">{t.enough ? pct(t.trialRate) : `${t.trials} sur ${t.sent}`}</dd></div>
                      <div><dt className="text-xs text-muted-foreground">Délai médian</dt><dd className="text-lg font-semibold tabular-nums">{hours(t.medianReplyHours)}</dd></div>
                    </dl>
                    {!t.enough && <p className="mt-2 text-xs text-muted-foreground">Trop peu d’envois pour des pourcentages fiables (moins de 10 résultats connus).</p>}
                  </CardContent>
                </Card>
                <p className="text-xs text-muted-foreground">
                  Les pourcentages de réponses et de STOP / refus excluent les envois de moins de 14 jours sans réponse ; le taux d’essais porte sur tous les envois, récents compris. « STOP / refus » compte toute opposition (STOP, « pas intéressé », « arrêtez »…). Les lignes de moins de 10 résultats affichent les nombres bruts : trop peu d’envois.
                </p>
                <StatTable title="Par accroche" first="Accroche" rows={summary.byAngle} />
                <StatTable title="Par métier" first="Métier" rows={summary.byNiche} />
                <StatTable title="Par ville" first="Ville" rows={summary.byCity} />
                <StatTable title="Par créneau d’envoi (heure de Paris)" first="Créneau" rows={summary.bySlot} />
              </>
            )}
          </section>

          <section className="space-y-3" aria-labelledby="perf-health">
            <h2 id="perf-health" className="font-heading text-base font-semibold">Santé des sites</h2>
            {data.health && (
              <>
                {data.health.issues.length === 0 ? (
                  <div role="status" className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">Aucun problème détecté.</div>
                ) : (
                  <ul className="space-y-2">
                    {data.health.issues.map((i) => (
                      <li key={`${i.businessId}-${i.text}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3 text-sm">
                        <Badge variant="outline" className={LEVEL_STYLE[i.level]}>{i.level}</Badge>
                        <Link href={`/commerces/${i.businessId}`} className="font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
                          {i.name}
                        </Link>
                        <span className="min-w-0 basis-full break-words text-muted-foreground sm:basis-auto">{i.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-sm text-muted-foreground">
                  {data.health.healthyCount} {data.health.healthyCount > 1 ? "sites sans problème" : "site sans problème"}
                </p>
              </>
            )}
          </section>
        </>
      )}
    </main>
  );
}
