/** Formules d'abonnement (businesses.plan, migration 010). NULL = Essentiel. */

export const PLANS = ["ESSENTIEL", "PREMIUM"] as const;
export type Plan = (typeof PLANS)[number];

export const PLAN_LABELS: Record<Plan, string> = {
  ESSENTIEL: "Essentiel 49 €",
  PREMIUM: "Premium 89 €",
};
