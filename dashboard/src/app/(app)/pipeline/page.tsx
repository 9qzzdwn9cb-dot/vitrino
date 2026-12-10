import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, Crown, DoorOpen, Hourglass, Mail, ScrollText, Search, Trash2 } from "lucide-react";

import { TeamStrip } from "@/components/game/team-strip";
import { BusinessCard } from "@/components/pipeline/business-card";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { listBusinesses } from "@/lib/businesses";
import { getAgentProfiles } from "@/lib/game";
import { PIPELINE_COLUMNS, STATUS_HINTS, STATUS_LABELS, type Status } from "@/lib/status";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Pipeline") };
}

const COLUMN_ICONS: Record<Status, React.ComponentType<{ className?: string }>> = {
  SCRAPED: Search,
  GENERATED: ScrollText,
  READY_TO_SEND: Mail,
  TRIAL: Hourglass,
  ACTIVE: Crown,
  PAST_DUE: AlertTriangle,
  CHURNED: DoorOpen,
  DISCARDED: Trash2,
};

export default async function PipelinePage({ searchParams }: PageProps<"/pipeline">) {
  await requireAdmin();
  const { vue } = await searchParams;
  const showDiscarded = vue === "ecartes";

  const [businesses, profiles] = await Promise.all([listBusinesses(), getAgentProfiles()]);

  const columns: Status[] = showDiscarded ? ["DISCARDED"] : PIPELINE_COLUMNS;
  const discardedCount = businesses.filter((b) => b.status === "DISCARDED").length;

  return (
    <main className="space-y-6 p-4">
      <section>
        <TeamStrip profiles={profiles} />
      </section>

      <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/40 pt-4">
        <div>
          <h1 className="font-heading text-xl font-bold tracking-tight">
            {showDiscarded ? "Prospects écartés" : "Carte des quêtes"}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {showDiscarded
              ? "Prospects archivés ou disqualifiés"
              : "Suivi du cycle de vie des commerces et des sites"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <Link href="/commerces/ajouter" className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2">
          Ajouter un commerce
        </Link>
        <Link href={showDiscarded ? "/pipeline" : "/pipeline?vue=ecartes"} className="text-xs sm:text-sm text-muted-foreground hover:underline">
          {showDiscarded ? "← Retour au pipeline" : `Voir les écartés (${discardedCount})`}
        </Link>
        </div>
      </div>

      {/* Colonnes avec icônes lucide */}
      <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-4">
        {columns.map((status) => {
          const items = businesses.filter((b) => b.status === status);
          const Icon = COLUMN_ICONS[status];
          return (
            <section
              key={status}
              aria-label={STATUS_LABELS[status]}
              className="flex w-72 shrink-0 snap-start flex-col rounded-xl bg-muted/50 p-2.5 xl:w-auto xl:min-w-52 xl:flex-1 xl:shrink"
            >
              <header className="px-1.5 pt-1 pb-2.5">
                <h2 className="flex items-center justify-between text-sm font-semibold font-heading">
                  <span className="flex items-center gap-1.5">
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span>{STATUS_LABELS[status]}</span>
                  </span>
                  <span className="rounded-full bg-background px-2 py-0.5 text-xs font-sans text-muted-foreground">
                    {items.length}
                  </span>
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">{STATUS_HINTS[status]}</p>
              </header>
              <div className="flex flex-col gap-2">
                {items.map((business) => (
                  <BusinessCard key={business.id} business={business} />
                ))}
                {items.length === 0 && (
                  <p className="px-1.5 py-6 text-center text-xs text-muted-foreground">Vide</p>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </main>
  );
}
