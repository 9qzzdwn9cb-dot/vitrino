import "server-only";

import { callApi } from "@/lib/api";
import { parseBudget, type BudgetView } from "@/lib/budget";

/** Budget lu auprès du backend. Injoignable ou réponse invalide = null, jamais d'exception. */
export async function getBudget(): Promise<BudgetView | null> {
  try {
    return parseBudget(await callApi<unknown>("/budget/month", { timeoutMs: 3_000 }));
  } catch {
    return null;
  }
}
