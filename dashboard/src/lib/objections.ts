/**
 * Réponses aux objections d'un prospect (fiche commerce, statuts GENERATED / READY_TO_SEND / TRIAL).
 * Texte construit par le code, sans IA : aucun prix, lien ni signature, et aucun chiffre hors données du commerce.
 * Module pur. Les familles et la normalisation sont le miroir exact de `backend/agents/outreach.py`
 * (`_FAMILY_WORDS`, `_normalize`, `niche_family`) ; un test vérifie la synchronisation des mots.
 */

export type Family = "ARTISAN" | "BEAUTE" | "PRATICIEN" | "BOUCHE" | "RESTAURANT" | "DEFAULT";

export const FAMILY_WORDS: Record<Exclude<Family, "DEFAULT">, readonly string[]> = {
  ARTISAN: ["plombier", "chauffagiste", "electricien", "peintre", "serrurier", "couvreur", "macon", "menuisier",
    "carreleur", "charpentier", "plaquiste", "artisan", "paysagiste", "jardinier"],
  BEAUTE: ["coiffeur", "coiffeuse", "coiffure", "barbier", "barber", "esthetique", "estheticienne", "institut",
    "onglerie", "beaute", "spa"],
  PRATICIEN: ["osteopathe", "osteo", "kine", "kinesitherapeute", "podologue", "sophrologue", "naturopathe",
    "dieteticien", "psychologue"],
  BOUCHE: ["boulangerie", "boulanger", "patisserie", "patissier", "boucherie", "boucher", "charcuterie",
    "fromagerie", "primeur", "epicerie", "chocolatier", "caviste", "traiteur", "fleuriste"],
  RESTAURANT: ["restaurant", "bistro", "bistrot", "brasserie", "pizzeria", "creperie", "cafe", "bar", "salon de the"],
};

/** Minuscules, sans accents, ponctuation remplacée par des espaces (mots entiers séparés par un espace). */
function normalize(text: string): string {
  const plain = text.toLowerCase().normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  return " " + (plain.match(/[a-z0-9]+/g) ?? []).join(" ") + " ";
}

/** Famille de métiers d'une niche : la première famille trouvée dans le texte l'emporte. */
export function nicheFamily(niche: string): Family {
  const text = normalize(niche);
  const plural = text.trimEnd().endsWith("s");
  let best: { pos: number; family: Family } | null = null;
  for (const [family, words] of Object.entries(FAMILY_WORDS) as [Family, readonly string[]][]) {
    for (const word of words) {
      let pos = text.indexOf(` ${word} `);
      if (pos < 0 && plural) pos = text.indexOf(` ${word}s `);
      if (pos >= 0 && (best === null || pos < best.pos)) best = { pos, family };
    }
  }
  return best ? best.family : "DEFAULT";
}

export type DemoFacts = {
  hasCallButton: boolean;
  hasPartnerBooking: boolean;
  hasHours: boolean;
  hasReviews: boolean;
};

export const NO_FACTS: DemoFacts = { hasCallButton: false, hasPartnerBooking: false, hasHours: false, hasReviews: false };

const BOOKING_HOSTS = ["planity.com", "doctolib.fr", "treatwell.fr", "treatwell.com", "zenchef.com", "thefork.fr", "thefork.com"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPartnerUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return BOOKING_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** Faits de la démo lus dans le site_config (camelCase) ; tolérant : donnée illisible = fait absent. */
export function extractDemoFacts(config: unknown): DemoFacts {
  if (!isRecord(config)) return NO_FACTS;
  const hero = isRecord(config.hero) ? config.hero : {};
  const link = typeof hero.ctaLink === "string" ? hero.ctaLink.trim() : "";
  const hasCallButton = /^tel:\+?[0-9]{6,15}$/.test(link);
  // Réservation partenaire : seul hero.ctaLink peut la porter (aucun autre champ dans le contrat site_config).
  const hasPartnerBooking = isPartnerUrl(link);
  const practical = isRecord(config.practicalInfo) ? config.practicalInfo : {};
  const hasHours = Array.isArray(practical.hours) && practical.hours.some((h) => typeof h === "string" && h.trim() !== "");
  const social = isRecord(config.socialProof) ? config.socialProof : {};
  const hasReviews = Array.isArray(social.featuredReviews) && social.featuredReviews.length > 0;
  return { hasCallButton, hasPartnerBooking, hasHours, hasReviews };
}

export type ObjectionInput = {
  niche: string;
  oldWebsiteUrl: string | null;
  /** Score PageSpeed mobile de l'ancien site (0-100), null si inconnu. */
  auditScore: number | null;
  rating: number | null;
  reviewCount: number | null;
  facts: DemoFacts;
};

export type ObjectionReply = { id: string; objection: string; reply: string };

export const MAX_REPLY_LENGTH = 320;
export const SLOW_SITE_SCORE = 50;
/** Sous ce score (seuil « site lent » de la prospection, CLAUDE.md §7), le site est dit lent. */
export const VERY_SLOW_SITE_SCORE = 35;
export const GREAT_RATING = 4.5;
export const GREAT_REVIEWS = 20;

const CLIENTELE_SEARCH: Record<Family, string> = {
  ARTISAN: "vos futurs clients comparent les artisans sur leur téléphone avant d'appeler, et un site clair avec vos réalisations rassure avant le devis.",
  BEAUTE: "vos clients regardent vos réalisations et vos horaires sur leur téléphone avant de réserver.",
  PRATICIEN: "vos patients cherchent à vous connaître et à être rassurés avant de prendre rendez-vous, avec vos horaires et votre adresse sous la main.",
  BOUCHE: "vos clients aiment voir vos produits et vos horaires avant de passer en boutique.",
  RESTAURANT: "la carte et les horaires sont ce que vos clients cherchent d'abord sur mobile.",
  DEFAULT: "vos clients cherchent les commerces près de chez eux sur leur téléphone avant de se déplacer.",
};

function frenchNumber(n: number): string {
  return String(n).replace(".", ",");
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}

function existingSiteReply(input: ObjectionInput): string {
  const { auditScore, facts } = input;
  if (auditScore !== null && auditScore < SLOW_SITE_SCORE) {
    const verdict =
      auditScore < VERY_SLOW_SITE_SCORE
        ? "Sur téléphone, il s'affiche lentement et des visiteurs risquent de partir avant de vous appeler."
        : "C'est en dessous de ce qu'on attend d'un site consulté sur téléphone.";
    return `Votre site actuel obtient ${auditScore}/100 sur mobile selon l'outil de mesure de Google (PageSpeed). ${verdict} La démo est prête : comparez les deux sur votre mobile.`;
  }
  const offers: string[] = [];
  if (facts.hasCallButton) offers.push("un bouton Appeler");
  if (facts.hasPartnerBooking) offers.push("un accès direct à votre réservation en ligne");
  if (facts.hasReviews) offers.push("vos avis affichés");
  if (offers.length === 0) {
    return "La démo est prête : ouvrez-la sur votre téléphone à côté de votre site actuel et comparez. Vous jugerez sur pièce, sans rien changer pour le moment.";
  }
  return `La démo est prête : ouvrez-la sur votre téléphone à côté de votre site actuel. Elle propose ${joinList(offers)}. Comparez, vous jugerez sur pièce.`;
}

/** « a », « a et b », « a, b et c ». */
function joinFr(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}

export function objectionReplies(input: ObjectionInput): ObjectionReply[] {
  const family = nicheFamily(input.niche);
  const clients = family === "PRATICIEN" ? "vos patients" : "vos clients";
  const Clients = clients.charAt(0).toUpperCase() + clients.slice(1);

  const out: ObjectionReply[] = [];
  out.push({
    id: "reseaux",
    objection: "J'ai déjà Facebook / Instagram",
    reply: `Vos réseaux restent utiles, mais un site peut apparaître dans les recherches Google et s'ouvre sans compte ni application. ${Clients} y trouvent d'un coup ${joinFr([...(input.facts.hasHours ? ["les horaires"] : []), ...(input.facts.hasCallButton ? ["le bouton Appeler"] : []), "l'itinéraire"])}. Les deux se complètent.`,
  });
  if (input.oldWebsiteUrl) {
    out.push({ id: "site-existant", objection: "J'ai déjà un site", reply: existingSiteReply(input) });
  }
  out.push({
    id: "agence",
    objection: "Je suis déjà avec une agence",
    reply: "Vous pouvez tout à fait garder votre agence pour le moment. La démo est déjà prête : vous pouvez la comparer sur votre téléphone sans rien annuler. Sans engagement, résiliable chaque mois, et le nom de domaine reste à votre nom.",
  });
  out.push({
    id: "prix",
    objection: "C'est trop cher",
    reply: "L'essai est gratuit pendant sept jours, sans engagement, et il n'y a aucun frais de mise en service. Ensuite, c'est résiliable chaque mois. Vous jugez sur votre téléphone avant de décider quoi que ce soit.",
  });
  out.push({
    id: "temps",
    objection: "Je n'ai pas le temps",
    reply: "Nous nous occupons de tout : le site est déjà créé à partir de vos informations. Pour une modification, un simple message suffit, vous n'avez rien à configurer.",
  });
  const great =
    input.rating !== null && input.reviewCount !== null && input.rating >= GREAT_RATING && input.reviewCount >= GREAT_REVIEWS;
  const reviewsPart = great
    ? ` Vos ${input.reviewCount} avis Google à ${frenchNumber(input.rating as number)}/5 méritent d'être montrés.`
    : "";
  out.push({
    id: "besoin",
    objection: "Je n'ai pas besoin de site",
    reply: `Aujourd'hui, ${CLIENTELE_SEARCH[family]}${reviewsPart}`,
  });
  out.push({
    id: "reflechir",
    objection: "Je dois réfléchir",
    reply: "Aucun souci : prenez le temps de regarder la démo, sans rien vous engager. Nous reprenons contact plus tard, à la date qui vous convient.",
  });
  return out;
}

/** Statuts pour lesquels la carte est affichée (jamais PAST_DUE ni les autres). */
export const OBJECTION_STATUSES = ["GENERATED", "READY_TO_SEND", "TRIAL"] as const;
