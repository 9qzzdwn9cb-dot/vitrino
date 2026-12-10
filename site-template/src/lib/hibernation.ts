import { addDays, parisMidnight, parisToday } from "./flash-banner.ts";

/**
 * Mise en veille d'un site d'essai (fonctions pures, heure de Paris). Essai démarré à J+0 (jour de Paris
 * de `trial_started_at`) ; à partir de minuit Paris qui ouvre J+8, un site encore en TRIAL est en veille.
 * Le statut en base ne change pas. Champ absent (migration 017 pas appliquée) : jamais de veille.
 */
export const HIBERNATION_DAY = 8;

/** Instant (minuit de Paris, changement d'heure compris) où la veille commence. */
export function hibernationStart(trialStartedAt: Date): Date {
  return new Date(parisMidnight(addDays(parisToday(trialStartedAt), HIBERNATION_DAY)));
}

export function isHibernating(status: string, trialStartedAt: Date | null | undefined, now: Date): boolean {
  if (status !== "TRIAL" || !trialStartedAt) return false;
  return now.getTime() >= hibernationStart(trialStartedAt).getTime();
}

/** Secondes avant l'entrée en veille, ou null (pas un essai, champ absent, ou déjà en veille). */
export function secondsUntilHibernation(status: string, trialStartedAt: Date | null | undefined, now: Date): number | null {
  if (status !== "TRIAL" || !trialStartedAt) return null;
  const remaining = hibernationStart(trialStartedAt).getTime() - now.getTime();
  return remaining > 0 ? Math.max(1, Math.ceil(remaining / 1000)) : null;
}

/** Numéro E.164 valide (`+` puis 8 à 15 chiffres), sinon null. */
export function founderWhatsapp(value: string | undefined): string | null {
  const v = value?.trim() ?? "";
  return /^\+\d{8,15}$/.test(v) ? v : null;
}

/** Lien WhatsApp « Réactiver mon site » (message pré-rempli, nom du commerce encodé). */
export function reactivationLink(whatsapp: string, businessName: string): string {
  const text = `Bonjour, je souhaite réactiver le site de ${businessName}.`;
  return `https://wa.me/${whatsapp.slice(1)}?text=${encodeURIComponent(text)}`;
}
