import { revalidateTag } from "next/cache";

import { env } from "@/lib/env";
import { isTooFast, OPT_OUT_BOT_RE, OPT_OUT_HOST_RE, optOutSlug } from "@/lib/opt-out";
import { siteTags } from "@/lib/site";

/**
 * Opposition à la prospection : POST /api/opposition (formulaire HTML natif, marche sans JavaScript).
 * Volontairement POST seulement : les aperçus de liens font des GET et ne doivent jamais déclencher l'opposition.
 * Le slug vient UNIQUEMENT du Host (jamais du corps). Écriture via la RPC `record_opt_out` (clé publishable),
 * qui n'agit que sur une démo de prospect. Aucune donnée personnelle dans les logs, aucune IP ni cookie stocké.
 */
const MAX_BODY_BYTES = 2 * 1024;
const BASE = "/ne-plus-etre-contacte";

function redirect(origin: string, path: `${typeof BASE}/merci` | `${typeof BASE}/erreur`): Response {
  return new Response(null, { status: 303, headers: { Location: `${origin}${path}`, "Cache-Control": "no-store" } });
}

function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

/** Lit le corps en refusant tout ce qui dépasse la limite (même sans Content-Length fiable). */
async function readLimited(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function POST(request: Request) {
  const rawHost = request.headers.get("host");
  if (!rawHost || !OPT_OUT_HOST_RE.test(rawHost)) return new Response("Bad Request", { status: 400 });

  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = forwarded === "http" || forwarded === "https" ? forwarded : new URL(request.url).protocol.replace(":", "");
  const origin = `${protocol === "http" ? "http" : "https"}://${rawHost.toLowerCase()}`;

  // Même origine uniquement (anti-CSRF).
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(requestOrigin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (originHost !== rawHost.toLowerCase()) return new Response("Forbidden", { status: 403 });
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("application/x-www-form-urlencoded") && !contentType.startsWith("multipart/form-data")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }

  const body = await readLimited(request);
  if (!body) return new Response("Payload Too Large", { status: 413 });

  let data: FormData;
  try {
    data = await new Response(body.slice().buffer, { headers: { "content-type": contentType } }).formData();
  } catch {
    return redirect(origin, `${BASE}/erreur`);
  }

  // Robots, envoi trop rapide : page de confirmation neutre, rien n'est écrit.
  if (OPT_OUT_BOT_RE.test(request.headers.get("user-agent") ?? "") || isTooFast(field(data, "t"), Date.now())) {
    return redirect(origin, `${BASE}/merci`);
  }

  try {
    const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
    const slug = optOutSlug(rawHost, PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN);
    // Domaine personnalisé ou racine : pas une démo de prospect, rien à écrire.
    if (!slug) return redirect(origin, `${BASE}/merci`);

    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_opt_out`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_slug: slug }),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[opposition] record_opt_out HTTP ${res.status}`);
      return redirect(origin, `${BASE}/erreur`);
    }
    // Démo réellement retirée (RPC → true) : expiration immédiate de CE cache seulement (comme /api/revalidate).
    const removed: unknown = await res.json().catch(() => null);
    if (removed === true) revalidateTag(siteTags.slug(slug), { expire: 0 });
  } catch (error) {
    console.error("[opposition] envoi perdu :", error instanceof Error ? error.name : "erreur inconnue");
    return redirect(origin, `${BASE}/erreur`);
  }
  return redirect(origin, `${BASE}/merci`);
}
