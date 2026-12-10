import { z } from "zod";

import { env } from "@/lib/env";
import { codeForStatus, exportFilenameFrom, MAX_EXPORT_BYTES, parseToken, type Action, type ErrorCode } from "@/lib/gerer";

/**
 * Appels serveur au backend (routes `/merchant/*`). Le secret de service et le jeton du commerçant ne quittent
 * jamais le serveur : aucun des deux n'est logué, ni reflété dans une erreur.
 */
const SESSION_TIMEOUT_MS = 10_000;
const PHOTO_TIMEOUT_MS = 60_000;
const EXPORT_TIMEOUT_MS = 60_000;

const sessionSchema = z.object({
  name: z.string(),
  status: z.string(),
  expiresAt: z.string(),
  banner: z.object({ text: z.string(), endsOn: z.string() }).nullable(),
  bannerSupported: z.boolean(),
  photosLeftToday: z.number().int().min(0),
});

export type MerchantSession = z.infer<typeof sessionSchema>;

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: ErrorCode };

export function merchantApiConfigured(): boolean {
  const { VITRO_API_URL, MERCHANT_API_SECRET } = env();
  return Boolean(VITRO_API_URL && MERCHANT_API_SECRET);
}

async function call(
  method: "POST" | "PUT",
  slug: string,
  path: string,
  token: string,
  action: Action,
  body: unknown,
  timeoutMs: number,
): Promise<ApiResult<unknown>> {
  const { VITRO_API_URL, MERCHANT_API_SECRET } = env();
  if (!VITRO_API_URL || !MERCHANT_API_SECRET || !parseToken(token) || !/^[a-z0-9-]{1,63}$/.test(slug)) {
    return { ok: false, code: "indisponible" };
  }
  try {
    const res = await fetch(`${VITRO_API_URL}/merchant/${slug}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${MERCHANT_API_SECRET}`,
        "X-Merchant-Token": token,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      let detail = "";
      try {
        const payload: unknown = await res.json();
        if (typeof payload === "object" && payload !== null && "detail" in payload && typeof payload.detail === "string") {
          detail = payload.detail;
        }
      } catch {
        detail = "";
      }
      // Statut seulement : ni jeton, ni contenu du formulaire.
      console.error(`[gerer] ${path} HTTP ${res.status}`);
      return { ok: false, code: codeForStatus(res.status, action, detail) };
    }
    return { ok: true, data: await res.json() };
  } catch (error) {
    console.error(`[gerer] ${path} perdu :`, error instanceof Error ? error.name : "erreur inconnue");
    return { ok: false, code: "indisponible" };
  }
}

export async function fetchSession(slug: string, token: string): Promise<ApiResult<MerchantSession>> {
  const result = await call("POST", slug, "session", token, "bandeau", undefined, SESSION_TIMEOUT_MS);
  if (!result.ok) return result;
  const parsed = sessionSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "erreur" };
}

export async function putBanner(
  slug: string,
  token: string,
  banner: { text: string; endsOn: string } | null,
): Promise<ApiResult<unknown>> {
  return call("PUT", slug, "banner", token, banner ? "bandeau" : "retrait", { banner }, SESSION_TIMEOUT_MS);
}

export async function postPhoto(
  slug: string,
  token: string,
  photo: { filename: string; contentType: string; dataBase64: string },
): Promise<ApiResult<unknown>> {
  // Le backend réutilise le modèle PhotoUpload existant (snake_case).
  const body = { filename: photo.filename, content_type: photo.contentType, data_base64: photo.dataBase64 };
  return call("POST", slug, "photo", token, "photo", body, PHOTO_TIMEOUT_MS);
}

export type ExportResult = { ok: true; body: ArrayBuffer; filename: string } | { ok: false; code: ErrorCode };

/** Archive .zip du site (textes, données, photos utilisées), sans les demandes de devis. */
export async function postExport(slug: string, token: string): Promise<ExportResult> {
  const { VITRO_API_URL, MERCHANT_API_SECRET } = env();
  if (!VITRO_API_URL || !MERCHANT_API_SECRET || !parseToken(token) || !/^[a-z0-9-]{1,63}$/.test(slug)) {
    return { ok: false, code: "indisponible" };
  }
  try {
    const res = await fetch(`${VITRO_API_URL}/merchant/${slug}/export`, {
      method: "POST",
      headers: { Authorization: `Bearer ${MERCHANT_API_SECRET}`, "X-Merchant-Token": token },
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      let detail = "";
      try {
        const payload: unknown = await res.json();
        if (typeof payload === "object" && payload !== null && "detail" in payload && typeof payload.detail === "string") {
          detail = payload.detail;
        }
      } catch {
        detail = "";
      }
      console.error(`[gerer] export HTTP ${res.status}`);
      return { ok: false, code: codeForStatus(res.status, "export", detail) };
    }
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_EXPORT_BYTES) return { ok: false, code: "erreur" };
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_EXPORT_BYTES) return { ok: false, code: "erreur" };
    return { ok: true, body, filename: exportFilenameFrom(res.headers.get("content-disposition")) };
  } catch (error) {
    console.error("[gerer] export perdu :", error instanceof Error ? error.name : "erreur inconnue");
    return { ok: false, code: "indisponible" };
  }
}
