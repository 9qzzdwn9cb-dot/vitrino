import { parseHours, type Slot } from "@/lib/opening-hours";
import type { PublicSite } from "@/lib/site";

/**
 * Semaine d'ouverture à passer à la pastille, ou null si elle doit être masquée :
 * horaires illisibles, ou bandeau de fermeture (congés) actif.
 */
export function openWeekFor(site: PublicSite): Slot[][] | null {
  const { flashBanner, practicalInfo } = site.config;
  if (site.bannerActive && flashBanner?.kind === "closure") return null;
  const parsed = parseHours(practicalInfo.hours);
  return parsed.ok ? parsed.week : null;
}
