import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import { clearedCookie, GERER_COOKIE, GERER_PATH, parseToken, type ErrorCode, type OkCode } from "@/lib/gerer";
import { resolveSite } from "@/lib/resolve";

/** Aides communes des route handlers POST `/gerer/...` (même origine, corps borné, site déduit de l'hôte). */
const HOST_RE = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

export type GererContext = { host: string; origin: string; slug: string; token: string | null };

function originOf(request: Request, host: string): string {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = forwarded === "http" || forwarded === "https" ? forwarded : new URL(request.url).protocol.replace(":", "");
  return `${protocol === "http" ? "http" : "https"}://${host.toLowerCase()}`;
}

/** Corps `Response` d'erreur, ou le contexte (site résolu depuis l'hôte, jamais depuis le formulaire). */
export async function gererContext(request: Request, siteParam: string): Promise<GererContext | Response> {
  const host = request.headers.get("host");
  if (!host || !HOST_RE.test(host)) return new Response("Bad Request", { status: 400 });
  // Même origine uniquement (anti-CSRF) : en-tête Origin absent toléré (formulaire natif ancien), jamais une autre origine.
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(requestOrigin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (originHost !== host.toLowerCase()) return new Response("Forbidden", { status: 403 });
  }
  const resolved = await resolveSite(siteParam, GERER_PATH);
  if (resolved?.kind !== "site") return new Response("Not Found", { status: 404 });
  const token = parseToken(request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${GERER_COOKIE}=([^;]*)`))?.[1]);
  return { host, origin: originOf(request, host), slug: resolved.site.slug, token };
}

export function isConfigured(): boolean {
  const { VITRO_API_URL, MERCHANT_API_SECRET } = env();
  return Boolean(VITRO_API_URL && MERCHANT_API_SECRET);
}

/** Lit un corps en refusant tout ce qui dépasse `max` octets (même sans Content-Length fiable). */
export async function readLimited(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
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

/** 303 vers `/gerer?ok=...` ou `/gerer?erreur=...` (codes fixes seulement). Cookie supprimé si `clear`. */
export function backToGerer(ctx: Pick<GererContext, "origin" | "host">, result: { ok: OkCode } | { erreur: ErrorCode }, clear = false): Response {
  const query = "ok" in result ? `ok=${result.ok}` : `erreur=${result.erreur}`;
  const response = NextResponse.redirect(`${ctx.origin}${GERER_PATH}?${query}`, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  if (clear) response.cookies.set(clearedCookie(ctx.host));
  return response;
}
