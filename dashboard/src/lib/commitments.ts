/**
 * Délais promis aux clients (CGV, annexe RGPD art. 28) : fonctions PURES (testables avec node --test).
 * Le backend est la seule source des échéances : le QG ne recalcule jamais `dueAt`, il valide et met en forme.
 */

import { z } from "zod";

import type { TodayAction } from "./today.ts";

export const COMMITMENT_KINDS = ["MODIFICATION", "CONTENT_REMOVAL", "RIGHTS_REQUEST", "DATA_BREACH"] as const;
export const commitmentKindSchema = z.enum(COMMITMENT_KINDS);
export type CommitmentKind = z.infer<typeof commitmentKindSchema>;

/** Types liés à un commerce (la violation de données peut toucher plusieurs commerces : voir /obligations). */
export const BUSINESS_KINDS = ["MODIFICATION", "CONTENT_REMOVAL", "RIGHTS_REQUEST"] as const satisfies readonly CommitmentKind[];

export const KIND_LABELS: Record<CommitmentKind, string> = {
  MODIFICATION: "Modification de contenu — 72 h (CGV art. 2)",
  CONTENT_REMOVAL: "Retrait de contenu litigieux — 48 h (CGV 10.2)",
  RIGHTS_REQUEST: "Demande de droits RGPD à transmettre — 2 jours ouvrés (annexe art. 28, point 9)",
  DATA_BREACH: "Violation de données à notifier — 48 h (annexe art. 28, point 10)",
};

export const KIND_SHORT: Record<CommitmentKind, string> = {
  MODIFICATION: "Modification de contenu",
  CONTENT_REMOVAL: "Retrait de contenu litigieux",
  RIGHTS_REQUEST: "Demande de droits RGPD",
  DATA_BREACH: "Violation de données",
};

export const NOTE_MAX = 500;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Mêmes bornes que le backend : pas dans le futur (+ 2 min de tolérance), pas avant 30 jours. */
export const FUTURE_TOLERANCE_MS = 2 * MIN;
export const PAST_LIMIT_MS = 30 * DAY;
export const CANCEL_WINDOW_MS = DAY;

const isoDateTime = z.string().min(10).refine((s) => !Number.isNaN(Date.parse(s)), "Date invalide");

export const commitmentItemSchema = z.object({
  id: z.uuid(),
  businessId: z.uuid().nullable(),
  businessName: z.string().nullable(),
  kind: commitmentKindSchema,
  label: z.string(),
  receivedAt: isoDateTime,
  dueAt: isoDateTime,
  note: z.string().nullable(),
  messageId: z.uuid().nullable(),
  doneAt: isoDateTime.nullable(),
  overdue: z.boolean(),
  /** Facultatif : absent du contrat, utilisé pour « Annuler » si le backend le renvoie. */
  createdAt: isoDateTime.nullish(),
});
export type CommitmentItem = z.infer<typeof commitmentItemSchema>;

export const commitmentsViewSchema = z.object({
  items: z.array(commitmentItemSchema),
  monthModifications: z.number().int().min(0).nullable(),
  plan: z.enum(["ESSENTIEL", "PREMIUM"]).nullable(),
});
export type CommitmentsView = z.infer<typeof commitmentsViewSchema>;

/** Réponse invalide = null (le QG n'affiche alors rien d'inventé). */
export function parseCommitmentsView(raw: unknown): CommitmentsView | null {
  const parsed = commitmentsViewSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Contrôle de caractères de contrôle (hors retours à la ligne et tabulation) et longueur 1..500 après trim. */
export const noteSchema = z
  .string()
  .trim()
  .min(1)
  .max(NOTE_MAX)
  .refine((s) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s), "Caractères de contrôle interdits");

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export const createInputSchema = z
  .object({
    businessId: z.uuid().nullable(),
    kind: commitmentKindSchema,
    /** Valeur d'un champ datetime-local, en heure de Paris (AAAA-MM-JJTHH:mm). */
    receivedAtLocal: z.string().regex(LOCAL_RE),
    note: z.union([noteSchema, z.literal("")]).optional(),
    messageId: z.uuid().optional(),
  })
  .refine((v) => v.businessId !== null || v.kind === "DATA_BREACH", { message: "Un commerce est requis.", path: ["businessId"] })
  .refine((v) => v.messageId === undefined || v.businessId !== null, { message: "Message sans commerce.", path: ["messageId"] });
export type CreateInput = z.input<typeof createInputSchema>;

const PARIS_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function parisFields(ms: number): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const get: Record<string, number> = {};
  for (const p of PARIS_PARTS.formatToParts(new Date(ms))) if (p.type !== "literal") get[p.type] = Number(p.value);
  return { y: get.year, mo: get.month, d: get.day, h: get.hour, mi: get.minute, s: get.second };
}

function parisOffsetMs(ms: number): number {
  const f = parisFields(ms);
  return Date.UTC(f.y, f.mo - 1, f.d, f.h, f.mi, f.s) - Math.floor(ms / 1000) * 1000;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Instant -> valeur datetime-local en heure de Paris (AAAA-MM-JJTHH:mm). */
export function isoToParisLocal(iso: string | Date): string {
  const ms = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  const f = parisFields(ms);
  return `${pad(f.y, 4)}-${pad(f.mo)}-${pad(f.d)}T${pad(f.h)}:${pad(f.mi)}`;
}

/** Valeur datetime-local saisie en heure de Paris -> ISO UTC ; null si invalide ou inexistante (heure sautée au passage à l'heure d'été). */
export function parisLocalToIso(local: string): string | null {
  const m = LOCAL_RE.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  if (Number.isNaN(naive)) return null;
  const first = naive - parisOffsetMs(naive);
  const t = naive - parisOffsetMs(first);
  if (isoToParisLocal(new Date(t)) !== local) return null;
  return new Date(t).toISOString();
}

/** Vérifie la date de réception comme le backend (pas dans le futur, pas avant 30 jours). Renvoie un message d'erreur ou null. */
export function receivedAtError(iso: string, now: Date): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "Date de réception invalide.";
  if (t > now.getTime() + FUTURE_TOLERANCE_MS) return "La date de réception ne peut pas être dans le futur.";
  if (t < now.getTime() - PAST_LIMIT_MS) return "La date de réception ne peut pas remonter à plus de 30 jours.";
  return null;
}

function duration(ms: number): string {
  if (ms < MIN) return "moins d’1 min";
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MIN);
  if (days > 0) return hours > 0 ? `${days} j ${hours} h` : `${days} j`;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${minutes} min`;
}

/** « 1 j 4 h » avant l'échéance, « dépassé de 3 h » après. */
export function formatRemaining(dueAt: string, now: Date): string {
  const diff = Date.parse(dueAt) - now.getTime();
  return diff >= 0 ? duration(diff) : `dépassé de ${duration(-diff)}`;
}

export function isLate(item: Pick<CommitmentItem, "dueAt" | "doneAt" | "overdue">, now: Date): boolean {
  return item.doneAt === null && (item.overdue || Date.parse(item.dueAt) <= now.getTime());
}

/** « Annuler » : correction d'une erreur de saisie, seulement dans les 24 h après la création, tant que ce n'est pas fait. */
export function canCancel(item: Pick<CommitmentItem, "kind" | "doneAt" | "receivedAt" | "createdAt">, now: Date): boolean {
  // Violation de données et demande de droits se conservent (RGPD art. 33.5) : jamais d'annulation.
  if (item.doneAt !== null || (item.kind !== "MODIFICATION" && item.kind !== "CONTENT_REMOVAL")) return false;
  return now.getTime() - Date.parse(item.createdAt ?? item.receivedAt) < CANCEL_WINDOW_MS;
}

/** Quota Essentiel : 1 modification par mois ; l'alerte commence à la deuxième. */
export function quotaState(view: Pick<CommitmentsView, "plan" | "monthModifications">): { shown: boolean; count: number; exceeded: boolean } {
  if (view.plan === "PREMIUM" || view.monthModifications === null) return { shown: false, count: 0, exceeded: false };
  return { shown: true, count: view.monthModifications, exceeded: view.monthModifications > 1 };
}

/** Actions « Aujourd'hui » : engagements ouverts triés par échéance (le plus proche d'abord). */
export function commitmentActions(view: CommitmentsView | null, now: Date): TodayAction[] {
  if (!view) return [];
  return view.items
    .filter((i) => i.doneAt === null)
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id))
    .map((i) => {
      const late = isLate(i, now);
      return {
        kind: late ? ("COMMITMENT_LATE" as const) : ("COMMITMENT" as const),
        key: `commitment-${i.id}`,
        businessId: i.businessId,
        businessName: i.businessName ?? (i.kind === "DATA_BREACH" ? "Violation de données" : "Commerce supprimé"),
        href: i.businessId ? `/commerces/${i.businessId}` : "/obligations",
        at: i.dueAt,
        detail: `${KIND_SHORT[i.kind]} · ${late ? formatRemaining(i.dueAt, now) : `à traiter dans ${formatRemaining(i.dueAt, now)}`}`,
      };
    });
}

/** Tri de « Aujourd'hui » : priorité, puis échéance croissante pour les délais, date décroissante pour le reste. */
export function compareTodayActions(a: TodayAction, b: TodayAction, priority: Record<TodayAction["kind"], number>): number {
  const byPriority = priority[a.kind] - priority[b.kind];
  if (byPriority !== 0) return byPriority;
  const isDue = (x: TodayAction) => x.kind === "COMMITMENT" || x.kind === "COMMITMENT_LATE";
  if (isDue(a) && isDue(b)) return Date.parse(a.at) - Date.parse(b.at);
  return Date.parse(b.at) - Date.parse(a.at);
}
