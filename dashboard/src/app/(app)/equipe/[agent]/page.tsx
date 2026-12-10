import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AgentSandbox } from "@/components/equipe/agent-sandbox";
import { AgentInstructionsEditor } from "@/components/equipe/agent-instructions-editor";
import { AgentInstructionsHistory } from "@/components/equipe/agent-instructions-history";
import { AgentToggle } from "@/components/equipe/agent-toggle";
import { AgentAvatar } from "@/components/game/agent-avatar";
import { XpBar } from "@/components/game/xp-bar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { getAgent, MAX_INSTRUCTIONS_LENGTH } from "@/lib/agents";
import { requireAdmin } from "@/lib/auth";
import { getAgentProfiles, isAgentName } from "@/lib/game";
import { isSandboxAgent, type SandboxAgent } from "@/lib/sandbox";
import { adminDb } from "@/lib/supabase/admin";

/** Les 200 commerces les plus récemment modifiés utilisables pour l'essai (une seule page, ordre stable). */
async function sandboxBusinesses(agent: SandboxAgent): Promise<{ slug: string; label: string }[]> {
  const column = agent === "CONCIERGE" ? "site_config" : "raw_data";
  const { data, error } = await adminDb()
    .from("businesses")
    .select("slug, name, niche, status")
    .not(column, "is", null)
    .order("updated_at", { ascending: false })
    .order("id")
    .range(0, 199);
  if (error) {
    console.error("[dashboard] bac à sable, commerces :", error);
    return [];
  }
  return data.map((b) => ({ slug: b.slug, label: `${b.name} — ${b.niche} (${b.status})` }));
}

export async function generateMetadata({ params }: PageProps<"/equipe/[agent]">): Promise<Metadata> {
  await requireAdmin();
  const { agent: slug } = await params;
  const data = await getAgent(slug);
  if (!data) return { title: pageTitle("Agent introuvable") };
  return { title: pageTitle(`${data.agent.displayName} — Équipe`) };
}

export default async function AgentPage({ params }: PageProps<"/equipe/[agent]">) {
  await requireAdmin();
  const { agent: slug } = await params;
  const [data, profiles] = await Promise.all([getAgent(slug), getAgentProfiles()]);
  if (!data) notFound();

  const { agent, versions } = data;
  const profile = profiles.find((p) => p.name === agent.name);
  const agentName = isAgentName(agent.name) ? agent.name : "HUNTER";
  const sandboxAgent = isSandboxAgent(agent.name) ? agent.name : null;
  const sandboxList = sandboxAgent ? await sandboxBusinesses(sandboxAgent) : [];
  const state = profile?.state ?? (agent.enabled ? "idle" : "sleeping");

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <Link href="/equipe" className="text-sm text-muted-foreground hover:underline inline-flex items-center gap-1">
        ← Équipe
      </Link>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b pb-6">
        <div className="flex flex-col sm:flex-row items-start gap-4">
          {/* Grand avatar dans l'en-tête */}
          <div className="shrink-0">
            <AgentAvatar agent={agentName} state={state} size={96} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3">
              <h1 className="font-heading text-2xl font-bold tracking-tight">{agent.displayName}</h1>
              <span className="font-mono text-xs text-muted-foreground">({agent.name})</span>
            </div>
            <p className="text-sm text-muted-foreground mt-0.5">{agent.role}</p>

            {agent.groups.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-2">
                {agent.groups.map((group) => (
                  <Badge key={group.id} variant="secondary" className="text-xs">
                    {group.name}
                  </Badge>
                ))}
              </div>
            )}

            {/* XpBar */}
            <div className="mt-3 max-w-xs">
              {profile?.playable ? (
                <XpBar level={profile.level} xpRule={profile.xpRule} />
              ) : (
                <span className="text-xs text-muted-foreground italic">Bientôt en service</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href={`/equipe/discussion?fil=${encodeURIComponent(`AGENT:${agent.name}`)}`}
            className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Discuter avec {agent.displayName} →
          </Link>
          <AgentToggle
            key={`${agent.id}-${agent.enabled}`}
            agentId={agent.id}
            initialEnabled={agent.enabled}
            displayName={agent.displayName}
          />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Consignes</CardTitle>
        </CardHeader>
        <CardContent>
          <AgentInstructionsEditor
            key={agent.id}
            agentId={agent.id}
            initialInstructions={agent.instructions}
            maxLength={MAX_INSTRUCTIONS_LENGTH}
          />
        </CardContent>
      </Card>

      {sandboxAgent && (
        <Card>
          <CardHeader>
            <CardTitle className="font-heading text-lg">Bac à sable</CardTitle>
          </CardHeader>
          <CardContent>
            <AgentSandbox
              agentId={agent.id}
              agentName={sandboxAgent}
              enabled={agent.enabled}
              currentInstructions={agent.instructions}
              maxLength={MAX_INSTRUCTIONS_LENGTH}
              businesses={sandboxList}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Historique des consignes</CardTitle>
        </CardHeader>
        <CardContent>
          <AgentInstructionsHistory
            agentId={agent.id}
            currentInstructions={agent.instructions}
            versions={versions}
          />
        </CardContent>
      </Card>
    </main>
  );
}
