import { timingSafeEqual } from "node:crypto";

import { configIssues } from "./env.ts";

type RawEnv = Record<string, string | undefined>;

/** Comparaison à temps constant de l'en-tête `Authorization: Bearer <secret>`. */
export function isBearerAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export type HealthPayload = { ok: true; config: "complete" | "incomplete"; issues?: string[] };

/** Corps de /api/sante : le détail (`issues`) n'est donné qu'avec le bon secret. */
export function healthPayload(raw: RawEnv, authorization: string | null): HealthPayload {
  const issues = configIssues(raw);
  const payload: HealthPayload = { ok: true, config: issues.length === 0 ? "complete" : "incomplete" };
  if (isBearerAuthorized(authorization, raw.REVALIDATE_SECRET?.trim() || undefined)) payload.issues = issues;
  return payload;
}
