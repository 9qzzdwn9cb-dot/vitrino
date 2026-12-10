import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Clock } from "lucide-react";

import { AutopilotCard } from "@/components/equipe/autopilot-card";
import { GroupsManager } from "@/components/equipe/groups-manager";
import { AgentAvatar } from "@/components/game/agent-avatar";
import { XpBar } from "@/components/game/xp-bar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { agentSlug, listAgents, listGroups } from "@/lib/agents";
import { requireAdmin } from "@/lib/auth";
import { getAutopilot } from "@/lib/autopilot-server";
import { getAgentProfiles, isAgentName } from "@/lib/game";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Équipe d'agents") };
}

const dateFr = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

export default async function EquipePage() {
  await requireAdmin();

  const [agents, groups, profiles, autopilot] = await Promise.all([
    listAgents(),
    listGroups(),
    getAgentProfiles(),
    getAutopilot(),
  ]);

  return (
    <main className="mx-auto max-w-5xl space-y-8 p-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Équipe d&apos;agents</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Gestion des agents d&apos;acquisition, de production et de relation client.
          </p>
        </div>
        <Link
          href="/equipe/discussion"
          className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Discuter avec l&apos;équipe →
        </Link>
      </div>

      <AutopilotCard state={autopilot} />

      <div className="grid gap-4 sm:grid-cols-2">
        {agents.map((agent) => {
          const profile = profiles.find((p) => p.name === agent.name);
          const agentName = isAgentName(agent.name) ? agent.name : "HUNTER";
          const state = profile?.state ?? (agent.enabled ? "idle" : "sleeping");
          const excerpt = agent.instructions?.trim()
            ? agent.instructions.slice(0, 160) + (agent.instructions.length > 160 ? "…" : "")
            : null;

          return (
            <Link
              key={agent.id}
              href={`/equipe/${agentSlug(agent.name)}`}
              className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Card className="h-full transition-colors group-hover:border-foreground/30 group-hover:bg-muted/30">
                <CardHeader>
                  <div className="flex items-start gap-3">
                    <div className="shrink-0 mt-0.5">
                      <AgentAvatar agent={agentName} state={state} size={56} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <CardTitle className="font-heading text-lg group-hover:underline">
                            {agent.displayName}
                          </CardTitle>
                          <p className="text-xs text-muted-foreground mt-0.5">{agent.role}</p>
                        </div>
                        <Badge
                          variant={agent.enabled ? "default" : "secondary"}
                          className="flex items-center gap-1 text-xs shrink-0"
                        >
                          {agent.enabled ? (
                            <>
                              <CheckCircle2 className="size-3 text-emerald-400" />
                              <span>Actif</span>
                            </>
                          ) : (
                            <>
                              <Clock className="size-3 text-muted-foreground" />
                              <span>Désactivé</span>
                            </>
                          )}
                        </Badge>
                      </div>

                      {/* XpBar ou Bientôt en service */}
                      <div className="mt-3">
                        {profile?.playable ? (
                          <XpBar level={profile.level} xpRule={profile.xpRule} />
                        ) : (
                          <span className="text-xs text-muted-foreground italic">Bientôt en service</span>
                        )}
                      </div>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {agent.groups.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {agent.groups.map((group) => (
                        <Badge key={group.id} variant="secondary" className="text-xs">
                          {group.name}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {excerpt ? (
                    <p className="text-xs text-muted-foreground line-clamp-3 font-mono">
                      {excerpt}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground italic">
                      Aucune consigne spécifique
                    </p>
                  )}

                  <p className="text-[11px] text-muted-foreground border-t pt-2">
                    {agent.instructionsUpdatedBy
                      ? `Modifié par ${agent.instructionsUpdatedBy} le ${dateFr.format(new Date(agent.updatedAt))}`
                      : `Modifié le ${dateFr.format(new Date(agent.updatedAt))}`}
                  </p>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>

      <section className="space-y-4">
        <h2 className="font-heading text-xl font-semibold tracking-tight">Groupes</h2>
        <GroupsManager
          groups={groups}
          allAgents={agents.map((a) => ({ id: a.id, name: a.name, displayName: a.displayName }))}
        />
      </section>
    </main>
  );
}
