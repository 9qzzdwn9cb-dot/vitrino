/** Règles Hunter v2 (CLAUDE.md §7). Fonctions pures, utilisables côté client et serveur. */

/** Score de vendabilité minimal pour lancer le Copywriter sans confirmation. */
export const SELLABILITY_THRESHOLD = 70;

export type SiretStatus = "VERIFIED" | "TO_VERIFY";

/** Normalise un numéro français en E.164 (+33…) ; autres formats : chiffres conservés avec leur « + ». */
export function normalizePhone(raw: string): string {
  const compact = raw.replace(/[\s.\-()]/g, "");
  if (/^\+/.test(compact)) return compact;
  if (/^0033/.test(compact)) return `+33${compact.slice(4)}`;
  if (/^33\d{9}$/.test(compact)) return `+${compact}`;
  if (/^0\d{9}$/.test(compact)) return `+33${compact.slice(1)}`;
  return compact;
}

/** Mobile français (+336 / +337) : éligible au SMS. Les fixes vont dans la liste « À appeler ». */
export function isMobile(phone: string | null | undefined): boolean {
  if (!phone) return false;
  return /^\+33[67]\d{8}$/.test(normalizePhone(phone));
}

/** Colonnes Hunter v2 absentes (migration 011 non appliquée) : on lit sans elles. */
export function isMissingHunterColumn(error: { code?: string; message: string }): boolean {
  if (!/sellability_score|siret_status/i.test(error.message)) return false;
  return error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|could not find/i.test(error.message);
}

export function siretRegistryUrl(siret: string): string {
  return `https://annuaire-entreprises.data.gouv.fr/etablissement/${encodeURIComponent(siret)}`;
}

/** Raison pour laquelle aucun SMS n'est possible, ou null. Le numéro du commerce ET le destinataire doivent être mobiles. */
export function smsBlockReason(info: { phone: string | null; to: string | null; siretStatus: SiretStatus }): string | null {
  if (info.siretStatus === "TO_VERIFY") return "SIRET à vérifier : aucun SMS possible.";
  if (!isMobile(info.phone) || !isMobile(info.to)) return "Numéro fixe ou invalide : à appeler, pas de SMS.";
  return null;
}
