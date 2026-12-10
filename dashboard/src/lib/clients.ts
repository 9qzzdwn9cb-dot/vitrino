/**
 * Liste « Clients » (essais, clients, impayés) : tri et éligibilité des boutons de contact.
 * Module PUR (import relatifs avec extension) : testable avec `node --test`.
 */
import { isSendingWindow } from "./sending-window.ts";

export type ClientStatus = "TRIAL" | "ACTIVE" | "PAST_DUE";
export const CLIENT_STATUSES: readonly ClientStatus[] = ["TRIAL", "ACTIVE", "PAST_DUE"];

export type ClientRow = {
  id: string;
  name: string;
  status: ClientStatus;
  /** Jour d'essai (jours de Paris depuis le début de l'essai) ; null hors essai ou date inconnue. */
  trialDay: number | null;
};

const GROUP: Record<ClientStatus, number> = { PAST_DUE: 0, TRIAL: 1, ACTIVE: 2 };

/** Impayés d'abord, puis essais (jour d'essai décroissant : fin proche d'abord), puis clients ; nom en dernier ressort. */
export function sortClients<T extends ClientRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    if (GROUP[a.status] !== GROUP[b.status]) return GROUP[a.status] - GROUP[b.status];
    if (a.status === "TRIAL") {
      const d = (b.trialDay ?? -1) - (a.trialDay ?? -1);
      if (d !== 0) return d;
    }
    return a.name.localeCompare(b.name, "fr") || a.id.localeCompare(b.id);
  });
}

export const isE164 = (phone: string | null | undefined): phone is string => !!phone && /^\+[1-9]\d{7,14}$/.test(phone);
export const isFrenchMobile = (phone: string | null | undefined): phone is string => !!phone && /^\+33[67]\d{8}$/.test(phone);

export type ContactActions = { call: boolean; whatsapp: boolean; callLater: boolean };

/**
 * Boutons de contact d'un commerce. Opposition ou liste d'opposition illisible : rien (échec fermé).
 * Appeler : numéro E.164 valide ET fenêtre 9h-19h Paris en semaine ; sinon `callLater` (texte « Appel possible… »).
 */
export function contactActions(input: { phone: string | null; optedOut: boolean; dncUnreadable: boolean; now: Date }): ContactActions {
  if (input.optedOut || input.dncUnreadable) return { call: false, whatsapp: false, callLater: false };
  const valid = isE164(input.phone);
  const inWindow = isSendingWindow(input.now);
  return { call: valid && inWindow, callLater: valid && !inWindow, whatsapp: isFrenchMobile(input.phone) };
}
