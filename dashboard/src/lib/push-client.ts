import { z } from "zod";

/** Logique pure des notifications push (importable côté client, serveur et tests). */

/** Clé publique VAPID base64url -> octets (applicationServerKey). Lève si la chaîne est invalide. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) throw new Error("Clé base64url invalide.");
  const base64 = value.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Chemin de clic accepté : relatif au QG, commençant par « / » (ni « // », ni « \ »). Sinon « / ». */
export function safeClickPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

/** Libellé d'appareil déduit du user agent (1..80 caractères). */
export function deviceLabel(userAgent: string): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return "Android";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "Mac";
  if (/Windows/i.test(userAgent)) return "Windows";
  return "Appareil";
}

const pushEndpoint = z.url({ protocol: /^https$/ }).max(2048);

/** Abonnement tel qu'envoyé au serveur (forme de subscription.toJSON() sans expirationTime). */
export const subscriptionSchema = z
  .object({
    endpoint: pushEndpoint,
    keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(128) }).strict(),
    label: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
export type PushSubscriptionInput = z.infer<typeof subscriptionSchema>;

export const endpointSchema = pushEndpoint;
