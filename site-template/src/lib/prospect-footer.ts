import type { SiteStatus } from "./site-config.ts";

/** Démo envoyée à un prospect : pas encore client (pas d'essai démarré). */
export function isProspectStatus(status: SiteStatus): boolean {
  return status === "GENERATED" || status === "READY_TO_SEND";
}

/**
 * Mentions d'information du pied de page selon le statut (CLAUDE.md §8, art. 14 RGPD) :
 * démo de prospect = notice + confidentialité + opposition ; essai = confidentialité seule ; client = rien.
 */
export function prospectFooter(status: SiteStatus): { notice: boolean; privacy: boolean; optOut: boolean } {
  const prospect = isProspectStatus(status);
  return { notice: prospect, privacy: prospect || status === "TRIAL", optOut: prospect };
}
