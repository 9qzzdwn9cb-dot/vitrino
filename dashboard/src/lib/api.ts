import "server-only";

import { env } from "@/lib/env";

/** Mission (table agent_jobs), telle que renvoyée par le backend FastAPI. */
export type Job = {
  id: string;
  agent_name: string;
  kind: "HUNT" | "ADD_BUSINESS" | "GENERATE_SITE" | "OUTREACH" | "EDIT_SITE" | "CALL_SUMMARY" | "SANDBOX";
  params: Record<string, unknown>;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  result: Record<string, unknown> | null;
  error: string | null;
  cost_usd: number;
  requested_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Champ `detail` brut de la réponse d'erreur (objet possible, ex. retryAfterSeconds). */
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

type CallInit = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; admin?: string; timeoutMs?: number };

/** Requête serveur -> backend, authentifiée par le secret partagé ; lève ApiError si le statut n'est pas 2xx. */
async function send(path: string, init: CallInit): Promise<Response> {
  const { VITRO_API_URL, VITRO_API_SECRET } = env();
  if (!VITRO_API_SECRET) throw new ApiError("VITRO_API_SECRET n'est pas configuré.", 503);

  let response: Response;
  try {
    response = await fetch(`${VITRO_API_URL.replace(/\/$/, "")}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${VITRO_API_SECRET}`,
        "Content-Type": "application/json",
        ...(init.admin ? { "X-Vitro-Admin": init.admin } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      redirect: "error", // jamais de redirection : le secret ne doit partir que vers VITRO_API_URL
      signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
    });
  } catch {
    throw new ApiError("Le backend ne répond pas (est-il lancé ?).", 502);
  }

  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const detail =
      typeof data?.detail === "string"
        ? data.detail
        : Array.isArray(data?.detail) // erreurs de validation FastAPI : [{loc, msg}, …]
          ? data.detail.map((e: { loc?: unknown[]; msg?: string }) => `${e.loc?.at(-1) ?? "?"} : ${e.msg}`).join(" · ")
          : `Erreur ${response.status}`;
    throw new ApiError(detail, response.status, data?.detail);
  }
  return response;
}

/** Appel serveur -> backend (réponse JSON). Jamais exécuté dans le navigateur. */
export async function callApi<T>(path: string, init: CallInit = {}): Promise<T> {
  const response = await send(path, init);
  if (response.status === 204) return undefined as T; // pas de corps (ex. DELETE)
  return (await response.json()) as T;
}

/** Appel serveur -> backend (réponse binaire, ex. une archive .zip) : octets et en-tête Content-Disposition. */
export async function callApiBytes(path: string, init: CallInit = {}): Promise<{ body: ArrayBuffer; contentDisposition: string | null }> {
  const response = await send(path, init);
  return { body: await response.arrayBuffer(), contentDisposition: response.headers.get("content-disposition") };
}

/** Appel serveur -> backend (réponse texte, ex. un SVG). */
export async function callApiText(path: string, init: CallInit = {}): Promise<string> {
  return (await send(path, init)).text();
}

export async function listJobs(limit = 30): Promise<Job[]> {
  return (await callApi<{ jobs: Job[] }>(`/jobs?limit=${limit}`)).jobs;
}
