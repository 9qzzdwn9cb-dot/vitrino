/** Affichage seul d'un nom de produit copié de l'ancien site : référence en fin de nom et MAJUSCULES. */
export type DisplayedProductName = { title: string; ref: string | null };

/** Référence de catalogue : 3 à 5 chiffres (2 chiffres = trop souvent un prix, une durée ou une taille). */
const TRAILING_REF = /^(.*\S)\s+(\d{3,5})$/u;
/** Mot juste avant le nombre qui en fait une quantité (« Boîte de 120 »), pas une référence. */
const QUANTITY_WORDS = new Set(["de", "d", "x", "par", "pour", "a", "à", "les", "des", "en", "sur", "au", "aux", "et", "ou", "lot", "pack", "n°", "no"]);

/**
 * `priceShown` : la référence n'est séparée que si le prix est affiché à côté ; sinon le nombre
 * peut être le prix ou la durée (« Massage 120 ») et reste dans le titre.
 */
export function displayProductName(name: string, { priceShown }: { priceShown: boolean }): DisplayedProductName {
  let title = name.trim();
  let ref: string | null = null;

  const match = priceShown ? TRAILING_REF.exec(title) : null;
  const before = match?.[1].split(/[\s']+/u).pop()?.toLocaleLowerCase("fr") ?? "";
  if (match && /\p{L}/u.test(match[1]) && !QUANTITY_WORDS.has(before)) {
    const year = Number(match[2]);
    const isYear = match[2].length === 4 && year >= 1900 && year <= 2099;
    if (!isYear) {
      title = match[1].trimEnd();
      ref = match[2];
    }
  }

  const letters = title.match(/\p{L}/gu)?.length ?? 0;
  if (letters >= 4 && !/\p{Ll}/u.test(title)) {
    const lower = title.toLocaleLowerCase("fr");
    title = lower.charAt(0).toLocaleUpperCase("fr") + lower.slice(1);
  }
  return { title, ref };
}
