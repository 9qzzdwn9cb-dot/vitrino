import type { Metadata } from "next";
import { AlertCircle, CheckCircle2, Clock, Loader2 } from "lucide-react";

import { AgentAvatar } from "@/components/game/agent-avatar";
import { AutoRefresh } from "@/components/missions/auto-refresh";
import { HuntForm } from "@/components/missions/hunt-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { ApiError, listJobs, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { isAgentName, type AgentName } from "@/lib/game";
import { parseAddResult } from "@/lib/add-business";
import { groupSkipped, parseSkipped } from "@/lib/hunt-skipped";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Missions") };
}

const dateFr = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" });

const STATUS: Record<
  Job["status"],
  {
    label: string;
    variant: "default" | "secondary" | "outline" | "destructive";
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  QUEUED: { label: "En attente", variant: "outline", icon: Clock },
  RUNNING: { label: "En cours…", variant: "secondary", icon: Loader2 },
  SUCCEEDED: { label: "Terminée", variant: "default", icon: CheckCircle2 },
  FAILED: { label: "Échec", variant: "destructive", icon: AlertCircle },
};

function describe(job: Job): string {
  const p = job.params as { niche?: string; city?: string; max_places?: number; generate?: boolean; slug?: string };
  if (job.kind === "HUNT") return `Hunter · ${p.niche} à ${p.city} · ${p.max_places} lieux${p.generate ? " + sites" : ""}`;
  if (job.kind === "ADD_BUSINESS") return "Hunter · ajout manuel d'un commerce";
  if (job.kind === "EDIT_SITE") {
    const e = job.params as { slug?: string; photo?: string };
    return e.photo ? `Concierge · photo ajoutée au site de ${e.slug}` : `Concierge · modification du site de ${e.slug}`;
  }
  if (job.kind === "SANDBOX") {
    const s = job.params as { agent?: string; slug?: string };
    return `Bac à sable · ${s.agent ?? "?"} sur ${s.slug ?? "?"}`;
  }
  if (job.kind === "CALL_SUMMARY") return `Concierge · résumé d'appel de ${p.slug}`;
  if (job.kind === "OUTREACH") return `Outreach · rédaction de ${(job.params as { limit?: number }).limit ?? "?"} message(s)`;
  return `Copywriter · site de ${p.slug}`;
}

function lootSummary(job: Job): string {
  const r = job.result as { found?: number; saved?: string[]; generated?: string[] } | null;
  if (job.kind === "HUNT") {
    const found = r?.found ?? 0;
    const saved = r?.saved?.length ?? 0;
    const generated = r?.generated?.length ?? 0;
    return `Butin : ${found} trouvés · ${saved} retenus · ${generated} sites`;
  }
  if (job.kind === "ADD_BUSINESS") return parseAddResult(job.result).kind === "created" ? "Butin : 1 fiche créée" : "Butin : aucune fiche créée";
  if (job.kind === "OUTREACH") {
    const o = job.result as { drafted?: string[]; skipped?: unknown[] } | null;
    return `Butin : ${o?.drafted?.length ?? 0} brouillon(s) à relire dans Messages · ${o?.skipped?.length ?? 0} écarté(s)`;
  }
  if (job.kind === "EDIT_SITE") {
    return (job.params as { photo?: string }).photo ? "Butin : 1 photo ajoutée" : "Butin : 1 proposition à valider dans la fiche du commerce";
  }
  if (job.kind === "SANDBOX") return "Butin : comparaison de consignes (rien n'est écrit)";
  if (job.kind === "CALL_SUMMARY") return "Butin : 1 proposition de résumé (rien n'est écrit sans validation)";
  return "Butin : 1 site généré";
}

function jobAgent(job: Job): AgentName {
  if (isAgentName(job.agent_name)) return job.agent_name;
  if (job.kind === "EDIT_SITE" || job.kind === "CALL_SUMMARY") return "CONCIERGE";
  return job.kind === "HUNT" || job.kind === "ADD_BUSINESS" ? "HUNTER" : job.kind === "OUTREACH" ? "OUTREACH" : "COPYWRITER";
}

function SkippedDetails({ result }: { result: unknown }) {
  const entries = parseSkipped(result);
  if (entries.length === 0) return null;
  const groups = groupSkipped(entries);
  return (
    <details className="text-xs">
      <summary className="cursor-pointer rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        Voir les écartés ({entries.length})
      </summary>
      <ul className="mt-2 space-y-2">
        {groups.map((g) => (
          <li key={g.reason}>
            <p className="font-medium text-foreground/90">
              {g.reason} <span className="tabular-nums text-muted-foreground">({g.names.length})</span>
            </p>
            <p className="break-words text-muted-foreground">{g.names.join(" · ")}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export default async function MissionsPage() {
  await requireAdmin();

  let jobs: Job[] = [];
  let apiError: string | null = null;
  try {
    jobs = await listJobs();
  } catch (error) {
    apiError = error instanceof ApiError ? error.message : "Backend indisponible.";
  }
  const active = jobs.some((job) => job.status === "QUEUED" || job.status === "RUNNING");
  const hunterWorking = jobs.some((job) => job.kind === "HUNT" && (job.status === "QUEUED" || job.status === "RUNNING"));

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <AutoRefresh active={active} />
      <div>
        <h1 className="font-heading text-xl font-bold tracking-tight">Expéditions</h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Suivi des explorations du Hunter et des générations du Copywriter
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="font-heading text-lg">Lancer une expédition</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Envoyer le Hunter explorer une ville et trouver de nouveaux prospects
            </p>
          </div>
          <div className="shrink-0">
            <AgentAvatar agent="HUNTER" state={hunterWorking ? "working" : "idle"} size={56} />
          </div>
        </CardHeader>
        <CardContent>
          <HuntForm />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Missions récentes</CardTitle>
        </CardHeader>
        <CardContent>
          {apiError ? (
            <p className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{apiError}</p>
          ) : jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune mission pour l&apos;instant.</p>
          ) : (
            <ul className="divide-y text-sm">
              {jobs.map((job) => {
                const isWorking = job.status === "QUEUED" || job.status === "RUNNING";
                const agent = jobAgent(job);
                const statusMeta = STATUS[job.status];
                const StatusIcon = statusMeta.icon;

                return (
                  <li key={job.id} className="space-y-2 py-3.5">
                    <div className="flex items-start gap-3">
                      <div className="shrink-0 mt-0.5">
                        <AgentAvatar agent={agent} state={isWorking ? "working" : "idle"} size={36} />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{describe(job)}</span>
                          <Badge variant={statusMeta.variant} className="flex items-center gap-1 text-xs">
                            <StatusIcon className={`size-3 ${job.status === "RUNNING" ? "animate-spin" : ""}`} />
                            <span>{statusMeta.label}</span>
                          </Badge>
                        </div>

                        {/* RUNNING/QUEUED : barre de progression indéterminée animée */}
                        {isWorking && (
                          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                            <div
                              className="h-full rounded-full bg-primary vitro-indeterminate"
                            />
                          </div>
                        )}

                        {/* SUCCEEDED : Butin */}
                        {job.status === "SUCCEEDED" && (
                          <p className="text-xs text-foreground/90 font-medium">
                            {lootSummary(job)}
                          </p>
                        )}

                        {/* HUNT terminée : commerces écartés et raisons */}
                        {job.status === "SUCCEEDED" && job.kind === "HUNT" && <SkippedDetails result={job.result} />}

                        {/* FAILED : icône + message */}
                        {job.status === "FAILED" && (
                          <div className="flex items-center gap-1.5 text-xs text-destructive">
                            <AlertCircle className="size-3.5 shrink-0" />
                            <span>{job.error || "Échec de la mission"}</span>
                          </div>
                        )}

                        <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground pt-0.5">
                          <span className="font-sans">
                            {Number(job.cost_usd) > 0 && (
                              <span className="mr-3 tabular-nums">{Number(job.cost_usd).toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} $</span>
                            )}
                            {dateFr.format(new Date(job.created_at))}
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
