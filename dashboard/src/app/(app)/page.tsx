import type { Metadata } from "next";
import Link from "next/link";

import { TeamStrip } from "@/components/game/team-strip";
import { CallList } from "@/components/today/call-list";
import { ActionList } from "@/components/today/action-list";
import { DemoVisitsTable } from "@/components/today/demo-visits";
import { formatToday, relativeTime } from "@/components/today/format";
import { Funnel } from "@/components/today/funnel";
import { NextSteps } from "@/components/today/next-steps";
import { Radar } from "@/components/today/radar";
import { PipelineStrip, StatTiles } from "@/components/today/stat-tiles";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { getCallList } from "@/lib/call-list";
import { getAgentProfiles } from "@/lib/game";
import { commitmentActions, compareTodayActions } from "@/lib/commitments";
import { getCommitments } from "@/lib/commitments-server";
import { monthlyReportActions } from "@/lib/monthly-report";
import { getMonthlyReports, pendingFrom } from "@/lib/monthly-report-server";
import { referralActions } from "@/lib/referral";
import { dueFrom, getReferrals } from "@/lib/referral-server";
import { obligationActions } from "@/lib/obligations";
import { getObligations } from "@/lib/obligations-server";
import { newContactsLabel } from "@/lib/contact-requests-view";
import { ACTION_PRIORITY, FUNNEL_DAYS, getToday } from "@/lib/today";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Aujourd'hui") };
}
export const dynamic = "force-dynamic";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="font-heading text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export default async function TodayPage() {
  await requireAdmin();
  const now = new Date();
  const [today, profiles, callList, obligations, commitments, monthlyReports, referrals] = await Promise.all([
    getToday(now),
    getAgentProfiles(),
    getCallList().catch((): Awaited<ReturnType<typeof getCallList>> => ({ items: [], error: "Liste « À appeler » indisponible." })),
    getObligations(),
    getCommitments(),
    // Lecture seule ; erreur (migration 025 absente…) = aucune action, la page continue.
    getMonthlyReports(now).then(
      (data) => monthlyReportActions(pendingFrom(data), data.period.month, now),
      (e: unknown) => {
        console.error("[today] bilans mensuels :", e instanceof Error ? e.message : e);
        return [];
      },
    ),
    // Lecture seule ; erreur (migration 028 absente…) = aucune action, la page continue.
    getReferrals(now).then(
      (items) => referralActions(dueFrom(items), now),
      (e: unknown) => {
        console.error("[today] parrainage :", e instanceof Error ? e.message : e);
        return [];
      },
    ),
  ]);
  const actions = [...today.actions, ...obligationActions(obligations), ...commitmentActions(commitments, now), ...monthlyReports, ...referrals].sort((a, b) =>
    compareTodayActions(a, b, ACTION_PRIORITY),
  );
  const date = formatToday(now);

  return (
    <main className="mx-auto max-w-4xl space-y-8 p-4">
      <header className="space-y-4">
        <div>
          <h1 className="font-heading text-xl font-bold tracking-tight">Aujourd’hui</h1>
          <p className="mt-0.5 text-sm capitalize text-muted-foreground">{date}</p>
        </div>
        <TeamStrip profiles={profiles} />
      </header>

      {(!today.visitsAvailable || !today.jobsAvailable) && (
        <div className="space-y-1 rounded-lg border border-dashed p-3 text-xs text-muted-foreground" role="status">
          {!today.visitsAvailable && <p>Appliquez la migration 008 dans Supabase pour activer le compteur de visites et les fins d’essai.</p>}
          {!today.jobsAvailable && <p>Backend arrêté : les agents ne peuvent pas travailler pour l’instant.</p>}
        </div>
      )}

      {today.configNotice && (
        <div className="space-y-1 rounded-lg border border-dashed p-3 text-xs text-muted-foreground" role="status">
          <p className="font-medium text-foreground">Configuration à compléter avant la mise en ligne</p>
          {today.configNotice.siteUnreachable && <p>Site injoignable pour le contrôle de configuration.</p>}
          {today.configNotice.items.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4">
              {today.configNotice.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {today.newQuotes.total > 0 && (
        <Section title={`${today.newQuotes.total} nouvelle${today.newQuotes.total > 1 ? "s" : ""} demande${today.newQuotes.total > 1 ? "s" : ""} de devis`}>
          <ul className="space-y-1 text-sm">
            {today.newQuotes.byBusiness.map((q) => (
              <li key={q.businessId}>
                <Link href={`/commerces/${q.businessId}#devis`} className="underline underline-offset-4">
                  {q.name}
                </Link>{" "}
                <span className="text-muted-foreground">
                  · {q.count} demande{q.count > 1 ? "s" : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {today.newContactRequests > 0 && (
        <Section title={newContactsLabel(today.newContactRequests)}>
          <Link href="/contacts" className="text-sm underline underline-offset-4">
            Ouvrir les messages de contact
          </Link>
        </Section>
      )}

      <Section title="Radar — prospects chauds">
        <Radar items={today.radar} now={now} unavailable={!today.visitsAvailable} />
      </Section>

      <Section title="À faire maintenant">
        <ActionList actions={actions} sendingWindow={today.sendingWindow} now={now} />
      </Section>

      <Section title={`À appeler (${callList.error ? "…" : callList.items.length})`}>
        <CallList items={callList.items} error={callList.error} />
      </Section>

      <Section title="Prochaines étapes">
        <NextSteps steps={today.nextSteps} />
      </Section>

      <Section title="Chiffres">
        <StatTiles stats={today.stats} week={today.week} />
      </Section>

      <Section title="Pipeline">
        <PipelineStrip pipeline={today.pipeline} />
      </Section>

      <Section title={`Entonnoir — ${FUNNEL_DAYS} derniers jours`}>
        <Funnel steps={today.funnel} />
      </Section>

      <Section title="Visites des démos">
        <DemoVisitsTable demos={today.demos} now={now} />
      </Section>

      {today.incidents.length > 0 && (
        <details className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            {today.incidents.length} incident{today.incidents.length > 1 ? "s" : ""} technique{today.incidents.length > 1 ? "s" : ""} (24 h)
          </summary>
          <ul className="mt-2 space-y-1">
            {today.incidents.map((i) => (
              <li key={i.id} className="break-words">
                {relativeTime(i.at, now)} · {(i.error ?? "erreur inconnue").slice(0, 160)}{" "}
                <Link href="/missions" className="underline underline-offset-4">
                  Missions
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </main>
  );
}
