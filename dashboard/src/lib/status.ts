/** Statuts du pipeline (businesses.status) et transitions manuelles autorisées. */

export const STATUSES = ["SCRAPED", "GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE", "CHURNED", "DISCARDED"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  SCRAPED: "Trouvés",
  GENERATED: "À valider",
  READY_TO_SEND: "Prêts à envoyer",
  TRIAL: "En essai",
  ACTIVE: "Clients",
  PAST_DUE: "Impayés",
  CHURNED: "Résiliés",
  DISCARDED: "Écartés",
};

export const STATUS_HINTS: Record<Status, string> = {
  SCRAPED: "Trouvés par le Hunter, site pas encore généré",
  GENERATED: "Site généré : relisez-le avant toute prospection",
  READY_TO_SEND: "Site validé, prêt pour l'agent Outreach",
  TRIAL: "Semaine d'essai gratuite en cours",
  ACTIVE: "Abonnés payants",
  PAST_DUE: "Paiement échoué : site en ligne pendant les relances",
  CHURNED: "Anciens clients",
  DISCARDED: "Prospects écartés (le Hunter ne les reproposera pas)",
};

/** Colonnes affichées dans le Kanban (les écartés sont dans une vue à part). */
export const PIPELINE_COLUMNS: Status[] = ["SCRAPED", "GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE", "CHURNED"];

export const TRANSITIONS = {
  validate: { label: "Valider le site", from: ["GENERATED"] },
  unvalidate: { label: "Annuler la validation", from: ["READY_TO_SEND"] },
  discard: { label: "Écarter", from: ["SCRAPED", "GENERATED", "READY_TO_SEND"] },
  restore: { label: "Réintégrer", from: ["DISCARDED"] },
  // Cycle client, manuel tant que Stripe n'est pas branché.
  startTrial: { label: "Démarrer l'essai", from: ["READY_TO_SEND"] },
  activate: { label: "Passer client (payé)", from: ["TRIAL", "PAST_DUE"] },
  markPastDue: { label: "Paiement échoué", from: ["ACTIVE"] },
  churn: { label: "Résilier", from: ["TRIAL", "ACTIVE", "PAST_DUE"] },
} as const satisfies Record<string, { label: string; from: readonly Status[] }>;

export type TransitionName = keyof typeof TRANSITIONS;

export function availableTransitions(status: Status): TransitionName[] {
  return (Object.keys(TRANSITIONS) as TransitionName[]).filter((name) =>
    (TRANSITIONS[name].from as readonly Status[]).includes(status),
  );
}

/** Statut d'arrivée (réintégrer dépend de l'existence d'un site généré). */
export function targetStatus(name: TransitionName, hasSite: boolean): Status {
  switch (name) {
    case "validate":
      return "READY_TO_SEND";
    case "unvalidate":
      return "GENERATED";
    case "discard":
      return "DISCARDED";
    case "restore":
      return hasSite ? "GENERATED" : "SCRAPED";
    case "startTrial":
      return "TRIAL";
    case "activate":
      return "ACTIVE";
    case "markPastDue":
      return "PAST_DUE";
    case "churn":
      return "CHURNED";
  }
}
