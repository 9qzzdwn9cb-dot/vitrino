import "server-only";

import { callApi } from "@/lib/api";
import { parseCommitmentsView, type CommitmentsView } from "@/lib/commitments";

/** Engagements lus auprès du backend (seule source des échéances). Injoignable ou réponse invalide = null, jamais d'exception. */
export async function getCommitments(businessId?: string): Promise<CommitmentsView | null> {
  try {
    const query = businessId ? `?businessId=${encodeURIComponent(businessId)}` : "";
    return parseCommitmentsView(await callApi<unknown>(`/commitments${query}`, { timeoutMs: 4_000 }));
  } catch {
    return null;
  }
}
