const DAY_FMT = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "long", day: "numeric", month: "long", year: "numeric" });
const RTF = new Intl.RelativeTimeFormat("fr-FR", { numeric: "always" });

export const formatToday = (d: Date) => DAY_FMT.format(d);

/** Moment relatif court (« il y a 2 h », « dans 1 j »), calculé par rapport à `now`. */
export function relativeTime(iso: string, now: Date): string {
  const diffMs = new Date(iso).getTime() - now.getTime();
  const abs = Math.abs(diffMs);
  const min = 60_000;
  if (abs < min) return "à l’instant";
  if (abs < 60 * min) return RTF.format(Math.round(diffMs / min), "minute");
  if (abs < 24 * 60 * min) return RTF.format(Math.round(diffMs / (60 * min)), "hour");
  return RTF.format(Math.round(diffMs / (24 * 60 * min)), "day");
}

export const percent = (r: number) => `${Math.round(r * 100)} %`;
