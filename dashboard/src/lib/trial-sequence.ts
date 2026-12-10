/**
 * Séquence d'extraits WhatsApp de l'essai gratuit (module PUR : testable avec `node --test`).
 * Aucun envoi automatique : le fondateur copie le texte (ou ouvre WhatsApp) et l'envoie lui-même.
 * Les jours sont des jours de Paris. Aucun chiffre n'est inventé : tout vient des entrées.
 */
import { parisDayOf } from "./radar.ts";
import { dateInWords } from "./trial-report.ts";

export const STEPS = ["J0", "J1", "J3", "J5", "J7"] as const;
export type Step = (typeof STEPS)[number];

export const STEP_DAY: Record<Step, number> = { J0: 0, J1: 1, J3: 3, J5: 5, J7: 7 };

export const isStep = (value: unknown): value is Step => typeof value === "string" && (STEPS as readonly string[]).includes(value);

/** Jours de Paris écoulés depuis le début de l'essai (même jour = 0 ; jamais négatif). */
export function trialDay(trialStartIso: string, now: Date): number {
  const start = parisDayOf(new Date(trialStartIso)).split("-").map(Number);
  const today = parisDayOf(now).split("-").map(Number);
  const diff = (Date.UTC(today[0], today[1] - 1, today[2]) - Date.UTC(start[0], start[1] - 1, start[2])) / 86_400_000;
  return Math.max(0, Math.round(diff));
}

/** Dernière étape dont le jour est ≤ `day` (J7 au-delà). */
export function currentStep(day: number): Step {
  let current: Step = "J0";
  for (const s of STEPS) if (STEP_DAY[s] <= day) current = s;
  return current;
}

export type SequenceInput = {
  brandName: string;
  businessName: string;
  contactName: string | null;
  /** Adresse publique : domaine du client s'il est branché, sinon URL de démo (sans ?apercu=1). */
  siteUrl: string;
  city: string | null;
  /** Score PageSpeed mobile de l'ANCIEN site mesuré par le Hunter (null = pas d'ancien site / non mesuré). */
  oldSiteMobileScore: number | null;
  /** Texte de buildTrialReport, repris tel quel à l'étape J5. */
  report: string;
  trialStartIso: string;
  trialEndIso: string;
  now: Date;
  sentSteps: readonly Step[];
};

export type SequenceStep = {
  step: Step;
  day: number;
  title: string;
  text: string;
  /** Le jour de cette étape est arrivé (ou passé). */
  due: boolean;
  sent: boolean;
  /** J5 : le lien de paiement n'existe pas encore (Stripe non branché), à ajouter à la main. */
  missingPaymentLink?: true;
};

/** État affiché : « today » = étape du jour non envoyée, « late » = passée non envoyée, « sent », « future ». */
export type StepState = "today" | "late" | "sent" | "future";

export function stepState(s: SequenceStep, current: Step): StepState {
  if (s.sent) return "sent";
  if (!s.due) return "future";
  return s.step === current ? "today" : "late";
}

export function buildSequence(input: SequenceInput): SequenceStep[] {
  const { brandName, businessName, contactName, siteUrl, city, oldSiteMobileScore, report } = input;
  const day = trialDay(input.trialStartIso, input.now);
  const hello = contactName && contactName.trim() ? `Bonjour ${contactName.trim()},` : "Bonjour,";
  const bye = `À bientôt,\n${brandName}`;
  const endWords = dateInWords(parisDayOf(new Date(input.trialEndIso)));
  const where = city && city.trim() ? ` à ${city.trim()}` : "";

  const texts: Record<Step, string> = {
    J0: [
      hello,
      `Votre site est en ligne : ${siteUrl}`,
      "Il n'y a ni compte à créer ni mot de passe : vous pouvez le montrer tel quel à vos clients.",
      "Un petit défi pour commencer : envoyez-moi ici une photo (votre vitrine, vos produits) ou un message vocal avec ce que vous voulez changer, et je m'en occupe.",
      bye,
    ].join("\n\n"),
    J1: [
      hello,
      oldSiteMobileScore !== null
        ? `Pour information, Google note votre ancien site ${oldSiteMobileScore}/100 sur mobile. Le nouveau est pensé d'abord pour le téléphone.`
        : "Le nouveau site est pensé d'abord pour le téléphone, là où vos clients vous cherchent.",
      "Je peux aussi ajouter un bandeau d'annonce tout en haut du site : une actualité, des congés, une nouveauté. Dites-moi le texte, je l'affiche.",
      bye,
    ].join("\n\n"),
    J3: [
      hello,
      `Voici une légende prête à publier sur Instagram ou Facebook pour annoncer votre nouveau site :\n\n« ${businessName}${where} a maintenant son site internet ! Horaires, contact et infos pratiques en un clic : ${siteUrl} »`,
      "Autre bonne idée : ajouter le lien sur votre fiche Google. Ouvrez votre fiche (Google Business Profile), touchez « Modifier le profil », puis « Site web », collez le lien et enregistrez.",
      bye,
    ].join("\n\n"),
    // Le bilan commence déjà par « Bonjour, » : on le reprend tel quel, sans second salut.
    J5: [
      report,
      "Pour continuer après l'essai, deux formules, sans engagement et résiliables chaque mois :\n- Essentiel 49 €/mois\n- Premium 89 €/mois (sans badge, modifications à la demande par WhatsApp)",
      "Je vous envoie le lien pour continuer si vous le souhaitez.",
      bye,
    ].join("\n\n"),
    J7: [
      hello,
      `C'est le dernier jour : votre essai gratuit se termine le ${endWords}.`,
      "Pour continuer, répondez simplement à ce message et je m'occupe de la suite. Si vous préférez arrêter, aucun souci, il n'y a rien à faire de votre côté.",
      bye,
    ].join("\n\n"),
  };
  const titles: Record<Step, string> = {
    J0: "Livraison du site",
    J1: "Bandeau d'annonce",
    J3: "Légende et fiche Google",
    J5: "Bilan et formules",
    J7: "Dernier jour",
  };

  return STEPS.map((step) => ({
    step,
    day: STEP_DAY[step],
    title: titles[step],
    text: texts[step],
    due: STEP_DAY[step] <= day,
    sent: input.sentSteps.includes(step),
    ...(step === "J5" ? { missingPaymentLink: true as const } : {}),
  }));
}
