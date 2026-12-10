/**
 * Calendrier des obligations : fonctions PURES (aucune dépendance serveur, testables avec node --test).
 * Le backend est la seule source de vérité des échéances : ici on valide la réponse et on met en forme.
 */

import { z } from "zod";

import type { TodayAction } from "./today.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const int = z.number().int();

export const obligationStateSchema = z.enum(["upcoming", "soon", "due_today", "overdue", "done", "pending"]);
export type ObligationState = z.infer<typeof obligationStateSchema>;

export const periodicitySchema = z.enum(["MONTHLY", "QUARTERLY"]);

export const obligationItemSchema = z.strictObject({
  kind: z.string().regex(/^[a-z_]{1,40}$/),
  period: z.string().regex(/^[0-9A-Za-z-]{1,20}$/),
  title: z.string(),
  detail: z.string(),
  dueOn: isoDate.nullable(),
  daysLeft: int.nullable(),
  state: obligationStateSchema,
  doneOn: isoDate.nullable(),
  amountCents: int.nullable(),
  needsAmount: z.boolean(),
  certainty: z.enum(["high", "medium", "low"]),
  sourceUrl: z.string(),
  verifiedOn: isoDate,
});
export type ObligationItem = z.infer<typeof obligationItemSchema>;

export const vatLevelSchema = z.enum(["ok", "watch", "over_base", "over_upper"]);
export type VatLevel = z.infer<typeof vatLevelSchema>;

export const obligationsViewSchema = z.strictObject({
  today: isoDate,
  settings: z.strictObject({
    companyCreatedOn: isoDate.nullable(),
    urssafPeriodicity: periodicitySchema,
    domainRenewalOn: isoDate.nullable(),
  }),
  items: z.array(obligationItemSchema),
  vat: z.strictObject({
    year: int,
    revenueCents: int,
    baseThresholdCents: int,
    upperThresholdCents: int,
    level: vatLevelSchema,
    note: z.string(),
  }),
  missing: z.array(z.string()),
});
export type ObligationsView = z.infer<typeof obligationsViewSchema>;

/** Parse strict d'une réponse API ; null si elle ne respecte pas le contrat. */
export function parseObligationsView(data: unknown): ObligationsView | null {
  const parsed = obligationsViewSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** « dans 7 jours », « demain », « aujourd'hui », « en retard de 3 jours », « avant la mise en production ». */
export function formatDue(item: Pick<ObligationItem, "dueOn" | "daysLeft" | "state">): string {
  if (item.state === "done") return "fait";
  if (item.dueOn === null) return "avant la mise en production";
  const d = item.daysLeft;
  if (d === null) return "";
  if (d < 0) return `en retard de ${plural(-d, "jour")}`;
  if (d === 0) return "aujourd’hui";
  if (d === 1) return "demain";
  return `dans ${plural(d, "jour")}`;
}

export const STATE_LABEL: Record<ObligationState, string> = {
  upcoming: "À venir",
  soon: "Bientôt",
  due_today: "Aujourd’hui",
  overdue: "En retard",
  done: "Fait",
  pending: "Avant la mise en production",
};

export const stateLabel = (state: ObligationState): string => STATE_LABEL[state];

const LONG_DATE = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** « 2026-12-15 » -> « mardi 15 décembre 2026 » (date calendaire, sans fuseau). */
export function formatLongDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : LONG_DATE.format(d);
}

/** Montant en euros depuis des centimes : 123456 -> « 1 234,56 € ». */
export function formatEuros(cents: number): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export const MAX_AMOUNT_CENTS = 100_000_000; // 1 000 000 €

/** « 1 234,56 » -> 123456 ; null si vide, négatif, non numérique ou > 1 000 000 €. */
export function parseEuroAmount(input: string): number | null {
  const cleaned = input.replace(/[\s  ]/g, "").replace(/€/g, "");
  if (!/^\d+([.,]\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.replace(",", ".").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > MAX_AMOUNT_CENTS) return null;
  return cents;
}

/** Libellé de la jauge TVA : chiffre d'affaires de l'année face aux deux seuils. */
export function vatGaugeLabel(vat: ObligationsView["vat"]): string {
  const ca = formatEuros(vat.revenueCents);
  const base = formatEuros(vat.baseThresholdCents);
  const upper = formatEuros(vat.upperThresholdCents);
  return `${ca} encaissés en ${vat.year} sur ${base} (seuil de base) ; seuil majoré ${upper}`;
}

export const VAT_LEVEL_LABEL: Record<VatLevel, string> = {
  ok: "Sous le seuil",
  watch: "À surveiller",
  over_base: "Seuil de base dépassé",
  over_upper: "Seuil majoré dépassé",
};

/** Part (0–100) du seuil majoré atteinte, pour la largeur de la barre. */
export function vatPercent(vat: ObligationsView["vat"]): number {
  if (vat.upperThresholdCents <= 0) return 0;
  return Math.max(0, Math.min(100, (vat.revenueCents / vat.upperThresholdCents) * 100));
}

/** Position (0–100) du seuil de base sur la barre. */
export function vatBasePercent(vat: ObligationsView["vat"]): number {
  if (vat.upperThresholdCents <= 0) return 0;
  return Math.max(0, Math.min(100, (vat.baseThresholdCents / vat.upperThresholdCents) * 100));
}

/**
 * Actions « Aujourd'hui » : échéances non faites en retard, du jour, à ≤ 7 jours (≤ 30 pour le domaine).
 * Le backend fournit l'état (`state`) : on ne recalcule aucune échéance.
 */
export function obligationActions(view: ObligationsView | null): TodayAction[] {
  if (!view) return [];
  const out: TodayAction[] = [];
  for (const item of view.items) {
    if (item.state !== "overdue" && item.state !== "due_today" && item.state !== "soon") continue;
    if (item.dueOn === null) continue;
    out.push({
      kind: "OBLIGATION",
      key: `obligation-${item.kind}-${item.period}`,
      businessId: null,
      businessName: item.title,
      href: "/obligations",
      at: `${item.dueOn}T12:00:00+01:00`,
      detail: formatDue(item),
    });
  }
  return out;
}
