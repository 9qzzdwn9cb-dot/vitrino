import { parseHours } from "./opening-hours.ts";
import { schemaOrgType } from "./schema-type.ts";

/** Données structurées schema.org LocalBusiness. Jamais de note ni d'avis (avis tiers interdits par Google). */

export type LocalBusinessInput = {
  name: string;
  url: string;
  image: string;
  /** Numéro brut (E.164 si connu), sans « tel: ». */
  telephone: string | null;
  /** Métier brut (`businesses.niche`) : fixe le type Schema.org. */
  niche?: string | null;
  address: string;
  hours: string[];
};

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

function hhmm(minutes: number): string {
  const m = minutes >= 1440 ? minutes - 1440 : minutes;
  if (minutes === 1440) return "23:59";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function openingHoursSpecification(hours: string[]) {
  const parsed = parseHours(hours);
  if (!parsed.ok) return null;
  const specs = parsed.week.flatMap((slots, day) =>
    slots.map((slot) => ({
      "@type": "OpeningHoursSpecification" as const,
      dayOfWeek: `https://schema.org/${DAYS[day]}`,
      opens: hhmm(slot.start),
      closes: hhmm(slot.end),
    })),
  );
  return specs.length > 0 ? specs : null;
}

/** JSON sérialisé sans jamais pouvoir fermer la balise <script>. */
export function localBusinessJsonLd(input: LocalBusinessInput): string {
  const spec = openingHoursSpecification(input.hours);
  const data = {
    "@context": "https://schema.org",
    "@type": schemaOrgType(input.niche ?? null),
    name: input.name,
    url: input.url,
    image: input.image,
    ...(input.telephone ? { telephone: input.telephone } : {}),
    address: input.address,
    ...(spec ? { openingHoursSpecification: spec } : {}),
  };
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}
