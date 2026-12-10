import "server-only";

import { adminDb } from "@/lib/supabase/admin";

/** Fil de discussion : 'TEAM', 'GROUP:<uuid>' ou 'AGENT:<NOM>' (même format que le backend). */
export const THREAD_KEY_RE = /^(TEAM|GROUP:[0-9a-f-]{36}|AGENT:[A-Z][A-Z_]{1,39})$/;

export type ChatTarget = {
  key: string;
  kind: "TEAM" | "GROUP" | "AGENT";
  label: string;
  description: string;
  /** Faux pour un agent désactivé (il ne répondra pas). */
  enabled: boolean;
};

export type HuntProposal = {
  type: "HUNT";
  summary: string;
  niche: string;
  city: string;
  max_places: number;
  generate: boolean;
};

export type InstructionsProposal = {
  type: "INSTRUCTIONS";
  summary: string;
  agent_name: string;
  instructions: string;
};

export type Proposal = HuntProposal | InstructionsProposal;

export type ChatMessage = {
  id: string;
  sender: "ADMIN" | "AGENT";
  agentName: string | null;
  /** Nom affiché de l'agent (ou null pour l'admin). */
  agentDisplayName: string | null;
  authorEmail: string | null;
  content: string;
  proposal: Proposal | null;
  proposalStatus: "PENDING" | "APPLIED" | "DISMISSED" | null;
  costUsd: number;
  createdAt: string;
};

/** Cibles possibles : toute l'équipe, chaque groupe, chaque agent. */
export async function listChatTargets(): Promise<ChatTarget[]> {
  const db = adminDb();
  const [{ data: groups, error: gError }, { data: agents, error: aError }] = await Promise.all([
    db.from("agent_groups").select("id, name, agent_group_members(agents(display_name))").order("name"),
    db.from("agents").select("name, display_name, role, enabled").order("created_at"),
  ]);
  if (gError || aError) throw new Error(`Lecture des cibles impossible : ${(gError ?? aError)?.message}`);

  type GroupRow = { id: string; name: string; agent_group_members: { agents: { display_name: string } | null }[] };
  return [
    { key: "TEAM", kind: "TEAM", label: "Toute l'équipe", description: "Tous les agents actifs répondent", enabled: true },
    ...(groups as unknown as GroupRow[]).map((g) => ({
      key: `GROUP:${g.id}`,
      kind: "GROUP" as const,
      label: g.name,
      description: g.agent_group_members.map((m) => m.agents?.display_name).filter(Boolean).join(", ") || "Groupe vide",
      enabled: true,
    })),
    ...agents.map((a) => ({
      key: `AGENT:${a.name}`,
      kind: "AGENT" as const,
      label: a.display_name,
      description: a.role,
      enabled: a.enabled,
    })),
  ];
}

/** Les 100 derniers messages d'un fil, du plus ancien au plus récent. */
export async function getThread(threadKey: string): Promise<ChatMessage[]> {
  if (!THREAD_KEY_RE.test(threadKey)) return [];
  const db = adminDb();
  const [{ data, error }, { data: agents }] = await Promise.all([
    db
      .from("agent_messages")
      .select("id, sender, agent_name, author_email, content, proposal, proposal_status, cost_usd, created_at")
      .eq("thread_key", threadKey)
      .order("created_at", { ascending: false })
      .limit(100),
    db.from("agents").select("name, display_name"),
  ]);
  if (error) throw new Error(`Lecture de la discussion impossible : ${error.message}`);
  const names = new Map((agents ?? []).map((a) => [a.name as string, a.display_name as string]));
  return data.reverse().map((m) => ({
    id: m.id,
    sender: m.sender,
    agentName: m.agent_name,
    agentDisplayName: m.agent_name ? (names.get(m.agent_name) ?? m.agent_name) : null,
    authorEmail: m.author_email,
    content: m.content,
    proposal: m.proposal,
    proposalStatus: m.proposal_status,
    costUsd: Number(m.cost_usd ?? 0),
    createdAt: m.created_at,
  }));
}
