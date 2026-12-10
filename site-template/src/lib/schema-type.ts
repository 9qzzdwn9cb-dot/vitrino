/** Métier (`businesses.niche`) -> type Schema.org le plus précis. Module pur. */

function words(niche: string): string[] {
  return niche
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Ordre = priorité. Un terme à plusieurs mots (« salon de the ») doit apparaître en suite de mots entiers.
const RULES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["CafeOrCoffeeShop", ["salon de the", "cafe"]],
  ["Bakery", ["boulangerie", "boulanger", "patisserie", "patissier"]],
  ["Florist", ["fleuriste", "fleurs"]],
  ["HairSalon", ["coiffeur", "coiffeuse", "coiffure", "barbier", "barber"]],
  ["BeautySalon", ["esthetique", "estheticienne", "institut", "onglerie", "beaute", "spa"]],
  ["Restaurant", ["restaurant", "bistro", "bistrot", "brasserie", "pizzeria", "creperie", "traiteur"]],
  ["BarOrPub", ["bar"]],
  ["MedicalBusiness", ["osteopathe", "osteo", "kine", "kinesitherapeute", "podologue"]],
  ["Plumber", ["plombier", "chauffagiste"]],
  ["Electrician", ["electricien"]],
  ["HousePainter", ["peintre"]],
  ["Locksmith", ["serrurier"]],
  ["RoofingContractor", ["couvreur"]],
  ["HomeAndConstructionBusiness", ["macon", "menuisier", "carreleur", "charpentier", "plaquiste", "artisan"]],
];

function containsSequence(haystack: string[], needle: string[]): boolean {
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((word, j) => haystack[i + j] === word)) return true;
  }
  return false;
}

export function schemaOrgType(niche: string | null): string {
  if (!niche) return "LocalBusiness";
  const tokens = words(niche);
  for (const [type, terms] of RULES) {
    if (terms.some((term) => containsSequence(tokens, term.split(" ")))) return type;
  }
  return "LocalBusiness";
}
