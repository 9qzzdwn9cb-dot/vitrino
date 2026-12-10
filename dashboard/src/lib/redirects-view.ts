/** Redirections 301 de l'ancien site (`site_config.redirects`) : lecture tolérante et libellés, lecture seule. */

export type RedirectRow = { from: string; to: string; label: string };

const TARGET_LABELS: Record<string, string> = {
  "/": "Accueil",
  "/#services": "Catalogue",
  "/#photos": "Photos",
  "/#infos": "Infos pratiques",
  "/#avis": "Avis",
  "/#faq": "FAQ",
  "/#devis": "Devis",
  "/mentions-legales": "Mentions légales",
};

export function redirectTargetLabel(target: string): string {
  return TARGET_LABELS[target] ?? target;
}

/** Ignore tout ce qui n'est pas une paire de chaînes ; champ absent ou illisible = liste vide. */
export function readRedirects(raw: unknown): RedirectRow[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  return Object.entries(raw)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([from, to]) => ({ from, to, label: redirectTargetLabel(to) }))
    .sort((a, b) => a.from.localeCompare(b.from));
}
