import "server-only";

import { adminDb } from "@/lib/supabase/admin";

/** Limite imposée aussi par la base (CHECK agents_instructions_length). */
export const MAX_INSTRUCTIONS_LENGTH = 4000;

export type AgentGroupRef = { id: string; name: string };

export type Agent = {
  id: string;
  /** Identifiant technique : HUNTER, COPYWRITER, OUTREACH, CONCIERGE. */
  name: string;
  displayName: string;
  role: string;
  instructions: string;
  instructionsUpdatedBy: string | null;
  model: string | null;
  enabled: boolean;
  updatedAt: string;
  groups: AgentGroupRef[];
};

export type AgentVersion = {
  id: string;
  instructions: string;
  author: string | null;
  createdAt: string;
};

export type AgentGroup = {
  id: string;
  name: string;
  description: string | null;
  members: { id: string; name: string; displayName: string }[];
};

/** Segment d'URL d'un agent : /equipe/copywriter <-> COPYWRITER. */
export function agentSlug(name: string): string {
  return name.toLowerCase();
}

type AgentRow = {
  id: string;
  name: string;
  display_name: string;
  role: string;
  instructions: string;
  instructions_updated_by: string | null;
  model: string | null;
  enabled: boolean;
  updated_at: string;
  agent_group_members: { agent_groups: { id: string; name: string } | null }[];
};

const AGENT_COLUMNS =
  "id, name, display_name, role, instructions, instructions_updated_by, model, enabled, updated_at, " +
  "agent_group_members(agent_groups(id, name))";

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    name: row.name,
    displayName: row.display_name,
    role: row.role,
    instructions: row.instructions,
    instructionsUpdatedBy: row.instructions_updated_by,
    model: row.model,
    enabled: row.enabled,
    updatedAt: row.updated_at,
    groups: row.agent_group_members
      .map((m) => m.agent_groups)
      .filter((g): g is AgentGroupRef => g !== null)
      .sort((a, b) => a.name.localeCompare(b.name, "fr")),
  };
}

export async function listAgents(): Promise<Agent[]> {
  const { data, error } = await adminDb().from("agents").select(AGENT_COLUMNS).order("created_at");
  if (error) throw new Error(`Lecture des agents impossible : ${error.message}`);
  return (data as unknown as AgentRow[]).map(toAgent);
}

/** Agent par son segment d'URL (ex. « copywriter »), avec ses 50 dernières versions de consignes. */
export async function getAgent(slug: string): Promise<{ agent: Agent; versions: AgentVersion[] } | null> {
  if (!/^[a-z_]{2,40}$/.test(slug)) return null;
  const db = adminDb();
  const { data, error } = await db.from("agents").select(AGENT_COLUMNS).eq("name", slug.toUpperCase()).maybeSingle();
  if (error) throw new Error(`Lecture de l'agent impossible : ${error.message}`);
  if (!data) return null;
  const agent = toAgent(data as unknown as AgentRow);

  const { data: versions, error: versionsError } = await db
    .from("agent_instruction_versions")
    .select("id, instructions, author, created_at")
    .eq("agent_id", agent.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (versionsError) throw new Error(`Lecture de l'historique impossible : ${versionsError.message}`);

  return {
    agent,
    versions: versions.map((v) => ({ id: v.id, instructions: v.instructions, author: v.author, createdAt: v.created_at })),
  };
}

export async function listGroups(): Promise<AgentGroup[]> {
  const { data, error } = await adminDb()
    .from("agent_groups")
    .select("id, name, description, agent_group_members(agents(id, name, display_name))")
    .order("name");
  if (error) throw new Error(`Lecture des groupes impossible : ${error.message}`);
  type Row = {
    id: string;
    name: string;
    description: string | null;
    agent_group_members: { agents: { id: string; name: string; display_name: string } | null }[];
  };
  return (data as unknown as Row[]).map((g) => ({
    id: g.id,
    name: g.name,
    description: g.description,
    members: g.agent_group_members
      .map((m) => m.agents)
      .filter((a): a is { id: string; name: string; display_name: string } => a !== null)
      .map((a) => ({ id: a.id, name: a.name, displayName: a.display_name })),
  }));
}
