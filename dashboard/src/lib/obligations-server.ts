import "server-only";

import { callApi } from "@/lib/api";
import { parseObligationsView, type ObligationsView } from "@/lib/obligations";

/** Calendrier lu auprès du backend (seule source de vérité). Backend injoignable ou réponse invalide = null, jamais d'exception. */
export async function getObligations(): Promise<ObligationsView | null> {
  try {
    return parseObligationsView(await callApi<unknown>("/obligations"));
  } catch {
    return null;
  }
}
