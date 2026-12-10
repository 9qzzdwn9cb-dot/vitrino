import "server-only";

import { ApiError, callApi } from "@/lib/api";
import { parseAutopilot, type AutopilotState } from "@/lib/autopilot";

export const AUTOPILOT_UNAVAILABLE = "Autopilote indisponible (migration 030 appliquée ?)";

/** Lecture de l'Autopilote ; null si le backend ne répond pas ou renvoie une forme inattendue. */
export async function getAutopilot(): Promise<AutopilotState | null> {
  try {
    return parseAutopilot(await callApi<unknown>("/autopilot"));
  } catch (error) {
    if (!(error instanceof ApiError)) console.error("[dashboard] lecture Autopilote :", error);
    return null;
  }
}
