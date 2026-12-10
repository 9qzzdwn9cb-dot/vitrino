export type ClickKind = "CALL" | "DIRECTIONS" | "BOOKING" | "CONTACT";

export const CLICK_KINDS: readonly ClickKind[] = ["CALL", "DIRECTIONS", "BOOKING", "CONTACT"];

function isKind(value: string): value is ClickKind {
  return (CLICK_KINDS as readonly string[]).includes(value);
}

/**
 * Type de clic d'intention d'un lien. `data-track` explicite prioritaire (valeur exacte, sinon ignorée) ;
 * `tel:` → CALL ; `/contact.vcf` (relatif ou absolu, même hôte) → CONTACT ; sinon null.
 */
export function clickKind(href: string, track?: string | null, host?: string | null): ClickKind | null {
  if (track && isKind(track)) return track;
  const value = href.trim();
  if (/^tel:/i.test(value)) return "CALL";
  if (/^\/contact\.vcf(?:[?#].*)?$/.test(value)) return "CONTACT";
  const absolute = /^https?:\/\/([^/?#]+)\/contact\.vcf(?:[?#].*)?$/i.exec(value);
  if (absolute && (!host || absolute[1].toLowerCase() === host.toLowerCase())) return "CONTACT";
  return null;
}

/** Valeur de `data-track` pour un bouton d'action : BOOKING si le lien est un https (réservation externe). */
export function trackFor(href: string): "BOOKING" | undefined {
  return /^https:\/\//i.test(href.trim()) ? "BOOKING" : undefined;
}
