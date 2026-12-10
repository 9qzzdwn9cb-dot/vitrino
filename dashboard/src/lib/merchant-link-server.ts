import "server-only";

import { callApi } from "@/lib/api";
import { parseMerchantLinkState, type MerchantLinkState } from "@/lib/merchant-link";

/** État du lien actif d'un commerce ; null = lecture impossible (« État du lien indisponible »). */
export async function getMerchantLinkState(slug: string): Promise<MerchantLinkState | null> {
  try {
    return parseMerchantLinkState(await callApi<unknown>(`/businesses/${encodeURIComponent(slug)}/merchant-link`, { timeoutMs: 8_000 }));
  } catch (error) {
    console.error("[fiche] lien de gestion :", error instanceof Error ? error.message : "erreur inconnue");
    return null;
  }
}
