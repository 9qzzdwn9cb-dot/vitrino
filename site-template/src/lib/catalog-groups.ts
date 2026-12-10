/** Regroupement du catalogue par occasion (fleuristes surtout), par mots-clés sur le nom. */

export type CatalogGroup<T> = { key: string; label: string; items: T[] };

type GroupKey = "bouquets" | "coeurs" | "plantes" | "deuil";

/** Ordre d'affichage. */
const DISPLAY: { key: GroupKey; label: string }[] = [
  { key: "bouquets", label: "Bouquets et compositions" },
  { key: "coeurs", label: "Cœurs" },
  { key: "plantes", label: "Plantes" },
  { key: "deuil", label: "Deuil" },
];
const OTHER = { key: "autres", label: "Autres créations" };

/** Priorité quand plusieurs groupes correspondent. */
const PRIORITY: GroupKey[] = ["deuil", "coeurs", "plantes", "bouquets"];

// Mots normalisés (sans accent, minuscules) ; le pluriel en « s » est accepté.
const WORDS: Record<GroupKey, string[]> = {
  bouquets: ["bouquet", "boite", "composition", "brassee", "panier"],
  coeurs: ["coeur"],
  plantes: ["plante", "orchidee", "rosier", "kalanchoe", "bonsai", "cactus", "succulente", "pot"],
  deuil: ["deuil", "funeraire", "mortuaire", "obseques", "funerailles"],
};
// Formes aussi utilisées pour des fêtes (« Gerbe de roses ») : deuil seulement avec un mot explicite.
const DEUIL_ONLY_WITH = ["couronne", "coussin", "raquette", "gerbe"];
const DEUIL_MARKERS = ["deuil", "funeraire", "mortuaire", "obseques", "funerailles", "adieu", "condoleance"];

function tokens(name: string): Set<string> {
  const plain = name
    .toLowerCase()
    .replace(/œ/g, "oe")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const set = new Set<string>();
  for (const word of plain.split(/[^a-z0-9]+/)) {
    if (!word) continue;
    set.add(word);
    if (word.endsWith("s") || word.endsWith("x")) set.add(word.slice(0, -1));
  }
  return set;
}

function classify(name: string): GroupKey | null {
  const words = tokens(name);
  const hit = (list: string[]) => list.some((word) => words.has(word));
  const matches = (key: GroupKey): boolean => {
    if (hit(WORDS[key])) return true;
    return key === "deuil" && hit(DEUIL_ONLY_WITH) && hit(DEUIL_MARKERS);
  };
  return PRIORITY.find(matches) ?? null;
}

/**
 * Groupes par occasion, ou null s'il vaut mieux garder l'affichage à plat :
 * il faut au moins 2 groupes reconnus de 2 produits chacun et 80 % de produits reconnus.
 */
export function groupCatalog<T extends { name: string }>(items: T[]): CatalogGroup<T>[] | null {
  if (items.length === 0) return null;
  const buckets = new Map<string, T[]>();
  let recognized = 0;
  for (const item of items) {
    const key = classify(item.name);
    if (key) recognized += 1;
    const id = key ?? OTHER.key;
    buckets.set(id, [...(buckets.get(id) ?? []), item]);
  }
  const solid = DISPLAY.filter(({ key }) => (buckets.get(key)?.length ?? 0) >= 2);
  if (solid.length < 2 || recognized / items.length < 0.8) return null;
  return [...DISPLAY, OTHER]
    .map(({ key, label }) => ({ key, label, items: buckets.get(key) ?? [] }))
    .filter((group) => group.items.length > 0);
}
