/**
 * Réception commune des formulaires HTML natifs (POST sans JavaScript) : /api/devis et /api/contact.
 * Même origine, taille maximale, type de contenu, anti-robot et délai minimal ; aucune donnée
 * de formulaire n'est jamais journalisée ici.
 */
// Ciblée : « bot » seul comme mot (pas dans « Cubot »), jamais « preview » (trop large).
const BOT_RE = /\b(?:bot|crawler|spider)\b|googlebot|bingbot|yandex|baiduspider|duckduckbot|slurp|facebookexternalhit|headlesschrome|lighthouse|pagespeed/i;
const MAX_BODY_BYTES = 8 * 1024;
const MIN_DELAY_MS = 3_000;
export const HOST_RE = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

/** Redirection 303 vers une page de retour du même site, jamais mise en cache. */
export function formRedirect(origin: string, path: string): Response {
  return new Response(null, { status: 303, headers: { Location: `${origin}${path}`, "Cache-Control": "no-store" } });
}

export function formField(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

/** Lit le corps en refusant tout ce qui dépasse la limite (même sans Content-Length fiable). */
export async function readLimited(request: Request): Promise<Uint8Array | null> {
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

/**
 * Origine du site : protocole transmis par le tunnel / proxy si présent, jamais une URL fournie
 * par le client. Null si l'en-tête Host est absent ou invalide.
 */
export function requestSiteOrigin(request: Request): { rawHost: string; origin: string } | null {
  const rawHost = request.headers.get("host");
  if (!rawHost || !HOST_RE.test(rawHost)) return null;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = forwarded === "http" || forwarded === "https" ? forwarded : new URL(request.url).protocol.replace(":", "");
  return { rawHost, origin: `${protocol === "http" ? "http" : "https"}://${rawHost.toLowerCase()}` };
}

export type FormIntake =
  | { ok: true; data: FormData }
  | { ok: false; response: Response };

/**
 * Contrôles communs avant lecture : même origine (anti-CSRF), type de contenu, taille, décodage.
 * `errorPath` : page de retour si le corps est illisible.
 */
export async function readFormData(request: Request, site: { rawHost: string; origin: string }, errorPath: string): Promise<FormIntake> {
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(requestOrigin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (originHost !== site.rawHost.toLowerCase()) return { ok: false, response: new Response("Forbidden", { status: 403 }) };
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("application/x-www-form-urlencoded") && !contentType.startsWith("multipart/form-data")) {
    return { ok: false, response: new Response("Unsupported Media Type", { status: 415 }) };
  }

  const body = await readLimited(request);
  if (!body) return { ok: false, response: new Response("Payload Too Large", { status: 413 }) };

  try {
    const data = await new Response(body.slice().buffer, { headers: { "content-type": contentType } }).formData();
    return { ok: true, data };
  } catch {
    return { ok: false, response: formRedirect(site.origin, errorPath) };
  }
}

/** Robot, champ piège rempli ou envoi trop rapide : succès silencieux, rien n'est écrit. */
export function isSilentDrop(request: Request, data: FormData): boolean {
  const stamp = Number(formField(data, "t"));
  const elapsed = Date.now() - stamp;
  const tooFast = formField(data, "t") !== "" && Number.isFinite(stamp) && elapsed >= -60_000 && elapsed < MIN_DELAY_MS;
  return BOT_RE.test(request.headers.get("user-agent") ?? "") || formField(data, "website") !== "" || tooFast;
}
