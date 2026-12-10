import { z } from "zod";

/** Logique pure de l'Autopilote (schémas, lecture de la réponse, formatage). Sans accès réseau ni base. */

const LABEL = /^[\p{L}\p{N}]([\p{L}\p{N}'’ -])*$/u;

const niche = z.string().trim().min(2, "Métier : 2 caractères au moins.").max(40, "Métier : 40 caractères au plus.").regex(LABEL, "Métier : lettres, espaces, apostrophes et tirets seulement.");
const city = z.string().trim().min(2, "Ville : 2 caractères au moins.").max(60, "Ville : 60 caractères au plus.").regex(LABEL, "Ville : lettres, espaces, apostrophes et tirets seulement.");

export const settingsSchema = z.object({
  enabled: z.boolean(),
  runHour: z.number().int().min(6).max(17),
  dailyCapUsd: z
    .number()
    .min(0.05)
    .max(5)
    .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "2 décimales au plus."),
  outreachLimit: z.number().int().min(0).max(20),
});

export const newTargetSchema = z.object({
  niche,
  city,
  maxPlaces: z.number().int().min(1).max(20),
  generate: z.boolean(),
});

export const targetPatchSchema = z
  .object({
    id: z.uuid(),
    enabled: z.boolean().optional(),
    maxPlaces: z.number().int().min(1).max(20).optional(),
    generate: z.boolean().optional(),
  })
  .refine((v) => v.enabled !== undefined || v.maxPlaces !== undefined || v.generate !== undefined, "Rien à modifier.");

export const targetIdSchema = z.uuid();

export const MAX_TARGETS = 10;

export type AutopilotSettings = { enabled: boolean; runHour: number; dailyCapUsd: number; outreachLimit: number; lastRunOn: string | null };
export type AutopilotTarget = {
  id: string;
  niche: string;
  city: string;
  maxPlaces: number;
  generate: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
};
export type AutopilotRun = {
  id: string;
  kind: "HUNT" | "OUTREACH";
  status: string;
  costUsd: number;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};
export type AutopilotState = { settings: AutopilotSettings; targets: AutopilotTarget[]; nextRunAt: string | null; runs: AutopilotRun[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null | undefined => (v === null ? null : typeof v === "string" ? v : undefined);

/** Valide la réponse de GET /autopilot ; null si elle n'a pas la forme attendue (jamais de valeur inventée). */
export function parseAutopilot(raw: unknown): AutopilotState | null {
  if (!isObj(raw) || !isObj(raw.settings) || !Array.isArray(raw.targets) || !Array.isArray(raw.runs)) return null;
  const s = raw.settings;
  const lastRunOn = strOrNull(s.lastRunOn);
  if (typeof s.enabled !== "boolean" || typeof s.runHour !== "number" || typeof s.dailyCapUsd !== "number" || typeof s.outreachLimit !== "number" || lastRunOn === undefined) return null;
  const nextRunAt = raw.nextRunAt === undefined ? null : strOrNull(raw.nextRunAt);
  if (nextRunAt === undefined) return null;

  const targets: AutopilotTarget[] = [];
  for (const t of raw.targets) {
    if (!isObj(t)) return null;
    const lastRunAt = strOrNull(t.lastRunAt);
    if (typeof t.id !== "string" || typeof t.niche !== "string" || typeof t.city !== "string" || typeof t.maxPlaces !== "number" || typeof t.generate !== "boolean" || typeof t.enabled !== "boolean" || typeof t.createdAt !== "string" || lastRunAt === undefined) return null;
    targets.push({ id: t.id, niche: t.niche, city: t.city, maxPlaces: t.maxPlaces, generate: t.generate, enabled: t.enabled, lastRunAt, createdAt: t.createdAt });
  }
  const runs: AutopilotRun[] = [];
  for (const r of raw.runs) {
    if (!isObj(r)) return null;
    const error = strOrNull(r.error);
    const finishedAt = strOrNull(r.finishedAt);
    if (typeof r.id !== "string" || (r.kind !== "HUNT" && r.kind !== "OUTREACH") || typeof r.status !== "string" || typeof r.costUsd !== "number" || typeof r.createdAt !== "string" || error === undefined || finishedAt === undefined) return null;
    runs.push({ id: r.id, kind: r.kind, status: r.status, costUsd: r.costUsd, params: isObj(r.params) ? r.params : {}, result: isObj(r.result) ? r.result : null, error, createdAt: r.createdAt, finishedAt });
  }
  return { settings: { enabled: s.enabled, runHour: s.runHour, dailyCapUsd: s.dailyCapUsd, outreachLimit: s.outreachLimit, lastRunOn }, targets, nextRunAt, runs };
}

/** « lundi 9 décembre à 7 h » (Europe/Paris), ou « Désactivé » ; null si la date est illisible.
 * Créneau du jour déjà ouvert (heure passée, pas encore lancé) : le backend vérifie toutes les 5 minutes, sauf plafond
 * du jour déjà atteint ou refus du budget : ne pas promettre d'heure. */
export function formatNextRun(iso: string | null, enabled: boolean, now: Date = new Date()): string | null {
  if (!enabled) return "Désactivé";
  if (!iso) return "Non planifié";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() <= now.getTime()) return "aujourd'hui, dès que possible (vérifié toutes les 5 minutes)";
  const parts = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Paris" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const minute = get("minute");
  const hour = `${Number(get("hour"))} h${minute === "00" ? "" : ` ${minute}`}`;
  return `${get("weekday")} ${get("day")} ${get("month")} à ${hour}`;
}

/** Date courte du journal, en heure de Paris : « 08/12 07:05 ». */
export function formatRunDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Date illisible";
  const parts = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Paris" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")} ${get("hour")}:${get("minute")}`;
}

/** Coût en dollars : 3 décimales sous 0,10 $, sinon 2 (« 0,042 $ », « 0,35 $ »). */
export function formatCostUsd(n: number): string {
  const digits = n < 0.1 && n > 0 ? 3 : 2;
  return `${n.toFixed(digits).replace(".", ",")} $`;
}

export const RUN_KIND_LABEL: Record<AutopilotRun["kind"], string> = { HUNT: "Chasse", OUTREACH: "Brouillons" };

export function runStatusLabel(status: string): string {
  switch (status) {
    case "SUCCEEDED": return "Terminé";
    case "FAILED": return "Échec";
    case "RUNNING": return "En cours";
    case "QUEUED": return "En attente";
    default: return status;
  }
}

/** Cible d'une chasse (« boulangerie à Lyon ») lue dans params, sinon null. */
export function runTargetLabel(run: AutopilotRun): string | null {
  if (run.kind !== "HUNT") return null;
  const n = run.params.niche ?? run.params.query;
  const c = run.params.city ?? run.params.location;
  if (typeof n === "string" && typeof c === "string") return `${n} à ${c}`;
  return typeof n === "string" ? n : null;
}

/** Résultat de « Lancer maintenant » en nombres. */
export function formatRunNow(r: { huntLaunched: boolean; huntPlaces: number; outreachLaunched: boolean; outreachRequested: number }): string {
  const hunt = r.huntLaunched ? `chasse lancée (${r.huntPlaces} lieu${r.huntPlaces > 1 ? "x" : ""})` : "aucune chasse lancée";
  const out = r.outreachLaunched ? `brouillons lancés (${r.outreachRequested} demandé${r.outreachRequested > 1 ? "s" : ""})` : "aucun brouillon lancé";
  return `${hunt[0].toUpperCase()}${hunt.slice(1)} ; ${out}.`;
}
