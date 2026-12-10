import "server-only";

/**
 * Mode jeu du QG : XP, niveaux, énergie et finances.
 * RÈGLE : tout est DÉRIVÉ DES VRAIES DONNÉES (aucune valeur décorative inventée).
 * Les formules sont exposées (`xpRule`) pour être affichées au survol.
 */

import { cache } from "react";

import { callApi } from "@/lib/api";
import { adminDb } from "@/lib/supabase/admin";

// -----------------------------------------------------------------------------
// Identité visuelle des agents (palette validée : dataviz validate_palette, mode sombre,
// surface #171d33 — lightness band, chroma, CVD, contraste : PASS). Ordre fixe.
// -----------------------------------------------------------------------------

export const AGENT_ORDER = ["HUNTER", "COPYWRITER", "OUTREACH", "CONCIERGE"] as const;
export type AgentName = (typeof AGENT_ORDER)[number];

export const AGENT_THEME: Record<AgentName, { color: string; label: string; accessory: string }> = {
  HUNTER: { color: "#d97706", label: "Hunter", accessory: "longue-vue" },
  COPYWRITER: { color: "#8b5cf6", label: "Copywriter", accessory: "plume" },
  OUTREACH: { color: "#059669", label: "Outreach", accessory: "porte-voix" },
  CONCIERGE: { color: "#3b82f6", label: "Concierge", accessory: "cloche" },
};

export function isAgentName(name: string): name is AgentName {
  return (AGENT_ORDER as readonly string[]).includes(name);
}

// -----------------------------------------------------------------------------
// Niveaux : seuil cumulé du niveau n = 25·n·(n−1)  (2 → 50 XP, 3 → 150, 4 → 300, 5 → 500…)
// -----------------------------------------------------------------------------

export function levelThreshold(level: number): number {
  return 25 * level * (level - 1);
}

export type Level = { level: number; xp: number; current: number; next: number; progress: number };

export function levelFromXp(xp: number): Level {
  let level = 1;
  while (xp >= levelThreshold(level + 1)) level += 1;
  const current = levelThreshold(level);
  const next = levelThreshold(level + 1);
  return { level, xp, current, next, progress: (xp - current) / (next - current) };
}

// -----------------------------------------------------------------------------
// Statistiques brutes (une seule passe sur la base)
// -----------------------------------------------------------------------------

const VALIDATED = ["READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE", "CHURNED"];

type Stats = {
  prospects: number; // commerces trouvés par le Hunter (raw_data présent)
  validated: number; // sites validés par l'admin (statut >= READY_TO_SEND)
  sitesGenerated: number; // agent_tasks GENERATE_SITE exécutées
  huntsSucceeded: number;
  draftsApproved: number; // brouillons Outreach approuvés par l'admin (y compris envoyés)
  messagesSent: number; // messages de prospection envoyés (agent_tasks SEND_MESSAGE EXECUTED)
  editsApplied: number; // modifications de site appliquées (agent_tasks EDIT_SITE EXECUTED)
  activeJobs: { agent_name: string; kind: string }[];
  enabledByAgent: Record<string, boolean>;
};

/** Mis en cache pour la durée d'une requête (plusieurs composants peuvent l'appeler). */
const loadStats = cache(async (): Promise<Stats> => {
  const db = adminDb();
  const [businesses, tasks, jobs, agents, outreach, edits] = await Promise.all([
    db.from("businesses").select("status, has_raw:raw_data->name"),
    db.from("agent_tasks").select("id", { count: "exact", head: true }).eq("action_type", "GENERATE_SITE").eq("status", "EXECUTED"),
    db.from("agent_jobs").select("agent_name, kind, status"),
    db.from("agents").select("name, enabled"),
    db.from("agent_tasks").select("status").eq("action_type", "SEND_MESSAGE").in("status", ["APPROVED", "EXECUTED"]),
    db.from("agent_tasks").select("id", { count: "exact", head: true }).eq("action_type", "EDIT_SITE").eq("status", "EXECUTED"),
  ]);
  for (const r of [businesses, tasks, jobs, agents, outreach, edits]) {
    if (r.error) throw new Error(`Lecture des statistiques impossible : ${r.error.message}`);
  }
  const rows = businesses.data ?? [];
  const jobRows = jobs.data ?? [];
  return {
    prospects: rows.filter((b) => b.has_raw).length,
    validated: rows.filter((b) => VALIDATED.includes(b.status)).length,
    sitesGenerated: tasks.count ?? 0,
    huntsSucceeded: jobRows.filter((j) => j.kind === "HUNT" && j.status === "SUCCEEDED").length,
    draftsApproved: (outreach.data ?? []).length,
    messagesSent: (outreach.data ?? []).filter((t) => t.status === "EXECUTED").length,
    editsApplied: edits.count ?? 0,
    activeJobs: jobRows.filter((j) => (j.status === "QUEUED" || j.status === "RUNNING") && j.kind !== "SANDBOX"), // un essai de consignes n'est pas une mission
    enabledByAgent: Object.fromEntries((agents.data ?? []).map((a) => [a.name, a.enabled])),
  };
});

// -----------------------------------------------------------------------------
// Profils de jeu des agents
// -----------------------------------------------------------------------------

export type AgentState = "idle" | "working" | "sleeping";

export type AgentGameProfile = {
  name: AgentName;
  state: AgentState;
  level: Level;
  /** Explication de l'XP, à afficher au survol (chiffres réels). */
  xpRule: string;
  /** Faux tant que l'agent n'est pas encore implémenté (Outreach, Concierge). */
  playable: boolean;
};

function xpFor(name: AgentName, s: Stats): { xp: number; rule: string; playable: boolean } {
  switch (name) {
    case "HUNTER":
      return {
        xp: 10 * s.prospects + 5 * s.huntsSucceeded,
        rule: `10 XP × ${s.prospects} prospect(s) retenu(s) + 5 XP × ${s.huntsSucceeded} expédition(s) réussie(s)`,
        playable: true,
      };
    case "COPYWRITER":
      return {
        xp: 10 * s.sitesGenerated + 20 * s.validated,
        rule: `10 XP × ${s.sitesGenerated} site(s) généré(s) + 20 XP × ${s.validated} site(s) validé(s)`,
        playable: true,
      };
    case "OUTREACH":
      return {
        xp: 10 * s.draftsApproved + 20 * s.messagesSent,
        rule: `10 XP × ${s.draftsApproved} message(s) approuvé(s) + 20 XP × ${s.messagesSent} message(s) envoyé(s)`,
        playable: true,
      };
    case "CONCIERGE":
      return {
        xp: 10 * s.editsApplied,
        rule: `10 XP × ${s.editsApplied} modification(s) de site appliquée(s)`,
        playable: true,
      };
    default:
      return { xp: 0, rule: "Agent pas encore en service : l'XP démarrera avec ses premières missions.", playable: false };
  }
}

export async function getAgentProfiles(): Promise<AgentGameProfile[]> {
  const stats = await loadStats();
  return AGENT_ORDER.map((name) => {
    const { xp, rule, playable } = xpFor(name, stats);
    const working = stats.activeJobs.some((j) => j.agent_name === name);
    const state: AgentState = stats.enabledByAgent[name] === false ? "sleeping" : working ? "working" : "idle";
    return { name, state, level: levelFromXp(xp), xpRule: rule, playable };
  });
}

// -----------------------------------------------------------------------------
// Budget IA = budget du jour restant (source : backend GET /budget)
// -----------------------------------------------------------------------------

export type Energy = { budgetUsd: number; spentUsd: number; remainingUsd: number; ratio: number };

export async function getEnergy(): Promise<Energy | null> {
  try {
    const b = await callApi<{ budget_usd: number; spent_today_usd: number; remaining_usd: number }>("/budget", {
      timeoutMs: 3_000,
    });
    return {
      budgetUsd: b.budget_usd,
      spentUsd: b.spent_today_usd,
      remainingUsd: b.remaining_usd,
      ratio: b.budget_usd > 0 ? Math.max(0, Math.min(1, b.remaining_usd / b.budget_usd)) : 0,
    };
  } catch {
    return null; // backend arrêté : la barre affiche « énergie inconnue »
  }
}

// -----------------------------------------------------------------------------
// Finances (30 derniers jours) — missions et discussions lancées depuis le QG
// -----------------------------------------------------------------------------

export type DailyCost = { date: string } & Record<AgentName, number>;

export type Finances = {
  days: DailyCost[]; // 30 jours glissants (étendus au 1er du mois), à l'heure de Paris, jours vides inclus
  byAgent: Record<AgentName, number>; // total 30 jours
  todayUsd: number;
  monthUsd: number; // mois calendaire en cours (UTC)
  prospects: number; // prospects retenus sur la période
  sitesGenerated: number;
  costPerProspect: number | null; // coût Hunter / prospects retenus, même période
  costPerSite: number | null; // coût Copywriter (missions GENERATE_SITE) / sites générés par mission
};

/** Date AAAA-MM-JJ à l'heure de Paris (la « journée » du fondateur, pas celle d'UTC). */
const PARIS_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
const day = (iso: string | Date) => PARIS_DAY.format(typeof iso === "string" ? new Date(iso) : iso);

export async function getFinances(): Promise<Finances> {
  const db = adminDb();
  // Fenêtre : 30 jours glissants, étendue au 1er du mois si besoin (sinon « ce mois-ci » serait tronqué
  // les mois de 31 jours). Marge de 1 jour pour le décalage UTC/Paris ; le filtrage fin se fait par jour de Paris.
  const todayParis = day(new Date());
  const firstDayParis = `${todayParis.slice(0, 8)}01`;
  const thirtyDaysAgo = day(new Date(Date.now() - 29 * 86_400_000));
  const startDay = firstDayParis < thirtyDaysAgo ? firstDayParis : thirtyDaysAgo;
  const since = new Date(`${startDay}T00:00:00Z`);
  since.setUTCDate(since.getUTCDate() - 1);
  const [jobs, chats, prospectsInWindow, stats] = await Promise.all([
    db.from("agent_jobs").select("agent_name, kind, status, cost_usd, created_at").gte("created_at", since.toISOString()),
    db.from("agent_messages").select("agent_name, cost_usd, created_at").eq("sender", "AGENT").gte("created_at", since.toISOString()),
    db.from("businesses").select("created_at").not("raw_data", "is", null).gte("created_at", since.toISOString()),
    loadStats(),
  ]);
  if (jobs.error || chats.error || prospectsInWindow.error) throw new Error("Lecture des finances impossible.");

  const empty = (): Record<AgentName, number> => ({ HUNTER: 0, COPYWRITER: 0, OUTREACH: 0, CONCIERGE: 0 });
  const byDay = new Map<string, Record<AgentName, number>>();
  for (let d = new Date(`${startDay}T12:00:00Z`); day(d) <= todayParis; d.setUTCDate(d.getUTCDate() + 1)) {
    byDay.set(day(d), empty());
  }

  const byAgent = empty();
  let siteJobsCost = 0;
  let siteJobs = 0;
  const add = (agent: string | null, cost: unknown, createdAt: string) => {
    if (!agent || !isAgentName(agent)) return;
    const value = Number(cost ?? 0);
    const bucket = byDay.get(day(createdAt));
    if (!bucket) return; // hors fenêtre : ni barre ni total (totaux = somme exacte des barres)
    bucket[agent] += value;
    byAgent[agent] += value;
  };
  for (const j of jobs.data ?? []) {
    add(j.agent_name, j.cost_usd, j.created_at);
    if (j.kind === "GENERATE_SITE" && j.status === "SUCCEEDED" && byDay.has(day(j.created_at))) {
      siteJobsCost += Number(j.cost_usd ?? 0);
      siteJobs += 1;
    }
  }
  for (const c of chats.data ?? []) add(c.agent_name, c.cost_usd, c.created_at);

  const days = [...byDay.entries()].map(([date, v]) => ({ date, ...v }));
  const total = (d: DailyCost) => AGENT_ORDER.reduce((sum, a) => sum + d[a], 0);
  const today = todayParis;
  const month = today.slice(0, 7);
  const prospects = (prospectsInWindow.data ?? []).filter((b) => byDay.has(day(b.created_at))).length;

  return {
    days,
    byAgent,
    todayUsd: days.filter((d) => d.date === today).reduce((s, d) => s + total(d), 0),
    monthUsd: days.filter((d) => d.date.startsWith(month)).reduce((s, d) => s + total(d), 0),
    prospects,
    sitesGenerated: stats.sitesGenerated,
    // Même période au numérateur et au dénominateur.
    costPerProspect: prospects > 0 ? byAgent.HUNTER / prospects : null,
    costPerSite: siteJobs > 0 ? siteJobsCost / siteJobs : null,
  };
}
