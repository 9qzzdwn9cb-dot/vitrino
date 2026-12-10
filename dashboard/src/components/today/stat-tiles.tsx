import Link from "next/link";

import type { TodayData } from "@/lib/today";

const USD = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD0 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

type Tile = { label: string; value: string; hint?: string };

function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-xl border bg-card p-3">
          <dt className="text-xs text-muted-foreground">{t.label}</dt>
          <dd className="mt-1 font-heading text-2xl font-bold tabular-nums">
            {t.value}
            {t.hint && <span className="ml-1 text-sm font-normal text-muted-foreground">{t.hint}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Activité des 7 derniers jours + situation du jour. */
export function StatTiles({ stats, week }: { stats: TodayData["stats"]; week: TodayData["week"] }) {
  const { energy } = stats;
  const replyRate = week.smsSent > 0 ? `${Math.round((week.replies / week.smsSent) * 100)} %` : undefined;
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">7 derniers jours</p>
      <Tiles
        tiles={[
          { label: "Sites générés", value: String(week.sitesGenerated) },
          { label: "SMS envoyés", value: String(week.smsSent) },
          { label: "Réponses reçues", value: String(week.replies), hint: replyRate ? `(${replyRate})` : undefined },
          { label: "Visites des démos", value: String(week.visits) },
        ]}
      />
      <p className="pt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Aujourd’hui</p>
      <Tiles
        tiles={[
          {
            label: "Budget IA restant",
            value: energy ? `${USD.format(energy.remainingUsd)} $` : "inconnu",
            hint: energy ? `sur ${USD0.format(energy.budgetUsd)} $` : undefined,
          },
          { label: "Essais en cours", value: String(stats.trials) },
          { label: "Clients actifs", value: String(stats.clients) },
          { label: "Prospects en réserve", value: String(stats.reserve), hint: "à générer, relire ou contacter" },
        ]}
      />
    </div>
  );
}

/** Nombre de commerces à chaque étape, avec lien vers le Kanban. */
export function PipelineStrip({ pipeline }: { pipeline: TodayData["pipeline"] }) {
  return (
    <Link href="/pipeline" className="block rounded-xl border bg-card p-3 hover:bg-muted/50">
      <dl className="grid grid-cols-3 gap-y-3 sm:grid-cols-7">
        {pipeline.map((p) => (
          <div key={p.status} className="text-center">
            <dd className="font-heading text-xl font-bold tabular-nums">{p.count}</dd>
            <dt className="text-xs text-muted-foreground">{p.label}</dt>
          </div>
        ))}
      </dl>
      <span className="sr-only">Ouvrir le pipeline</span>
    </Link>
  );
}
