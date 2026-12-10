import { z } from "zod";

/** Budget mensuel des API (source : backend GET /budget). Pur : aucun accès réseau. */

export const budgetSchema = z.object({
  budget_usd: z.number().nonnegative(),
  spent_today_usd: z.number().nonnegative(),
  remaining_usd: z.number(),
  monthly_budget_usd: z.number().positive(),
  spent_month_usd: z.number().nonnegative(),
  month_percent: z.number().int().nonnegative(),
  block_at_limit: z.boolean(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
});

export type BudgetView = z.infer<typeof budgetSchema>;

export function parseBudget(data: unknown): BudgetView | null {
  const parsed = budgetSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export const MIN_MONTHLY_USD = 0.5;
export const MAX_MONTHLY_USD = 1000;

/** « 15 » ou « 12,50 » → nombre ; null si vide, non numérique, < 0,50, > 1000 ou plus de 2 décimales. */
export function parseUsdAmount(raw: string): number | null {
  const text = raw.trim().replace(/\s/g, "").replace(/[$]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < MIN_MONTHLY_USD || value > MAX_MONTHLY_USD) return null;
  return value;
}

export type BudgetLevel = "ok" | "attention" | "alert" | "reached";

export function budgetLevel(percent: number): BudgetLevel {
  if (percent >= 100) return "reached";
  if (percent >= 80) return "alert";
  if (percent >= 50) return "attention";
  return "ok";
}

export function budgetLevelLabel(percent: number): string {
  return { ok: "OK", attention: "Attention", alert: "Alerte", reached: "Budget atteint" }[budgetLevel(percent)];
}

export function formatUsd2(amount: number): string {
  return `${amount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}
