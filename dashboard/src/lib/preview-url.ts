/**
 * Adresse de l'iframe d'aperçu : `base` (déjà marquée `apercu=1`) + `r` (révision du site)
 * + `n` (compteur du bouton « Recharger »). Sans révision ni rechargement, `base` est rendue telle quelle.
 */
export function previewSrc(base: string, rev: string | number | null | undefined, nonce = 0): string {
  const hashAt = base.indexOf("#");
  const head = hashAt === -1 ? base : base.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : base.slice(hashAt);
  const extra: string[] = [];
  if (rev !== null && rev !== undefined && rev !== "") extra.push(`r=${encodeURIComponent(String(rev))}`);
  if (nonce > 0) extra.push(`n=${Math.floor(nonce)}`);
  if (extra.length === 0) return base;
  return `${head}${head.includes("?") ? "&" : "?"}${extra.join("&")}${hash}`;
}
