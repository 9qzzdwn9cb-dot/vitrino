import type { SitePlan, SiteStatus } from "@/lib/site-config";

/**
 * Badge « Propulsé par … » : masqué uniquement pour un client Premium
 * (ACTIVE ou PAST_DUE). Démo, essai, Essentiel et formule non définie : visible.
 */
export function showBrandBadge(status: SiteStatus, plan: SitePlan | null): boolean {
  return !((status === "ACTIVE" || status === "PAST_DUE") && plan === "PREMIUM");
}
