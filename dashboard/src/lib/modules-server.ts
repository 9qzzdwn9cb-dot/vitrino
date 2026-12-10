import "server-only";

import { ApiError, callApi } from "@/lib/api";
import { parseModules, type ModuleView } from "@/lib/modules";

export type ModulesState = { ok: true; modules: ModuleView[] } | { ok: false; message: string };

/** Lecture tolérante : un échec du backend donne un message, jamais une exception (la fiche reste utilisable). */
export async function getModules(slug: string, admin: string): Promise<ModulesState> {
  try {
    const data = await callApi<unknown>(`/businesses/${encodeURIComponent(slug)}/modules`, { admin, timeoutMs: 15_000 });
    const modules = parseModules(data);
    if (modules.length === 0) return { ok: false, message: "Réponse du backend illisible." };
    return { ok: true, modules };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Modules indisponibles." };
  }
}
