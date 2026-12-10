/** Saisie « date + heure à Paris » -> instant ISO (gère l'heure d'été sans dépendance). */

const PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Paris",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Décalage de Paris par rapport à UTC (ms) à l'instant donné. */
function parisOffsetMs(at: number): number {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return asUtc - Math.floor(at / 60_000) * 60_000;
}

/** « 2026-11-23T09:30 » (heure de Paris) -> ISO UTC, ou null si invalide. */
export function parisLocalToIso(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let guess = naive - parisOffsetMs(naive);
  guess = naive - parisOffsetMs(guess);
  const date = new Date(guess);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
