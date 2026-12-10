const FMT = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Paris" });

/** Date JJ/MM/AAAA en heure de Paris, ou null si la valeur est illisible. */
export function formatParisDate(iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : FMT.format(date);
}
