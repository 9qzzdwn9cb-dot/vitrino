/**
 * Commerces écartés par une mission HUNT (`job.result.skipped`) : module PUR, testable avec `node --test`.
 * La forme est validée strictement ; les entrées invalides sont ignorées sans erreur.
 */
import { z } from "zod";

const skippedEntrySchema = z.object({ name: z.string(), reason: z.string() });

export type SkippedEntry = z.infer<typeof skippedEntrySchema>;
export type SkippedGroup = { reason: string; names: string[] };

/** Entrées valides de `result.skipped` (tableau attendu ; tout le reste est ignoré). Noms et raisons vides écartés. */
export function parseSkipped(result: unknown): SkippedEntry[] {
  if (typeof result !== "object" || result === null || !("skipped" in result)) return [];
  const raw = (result as { skipped: unknown }).skipped;
  if (!Array.isArray(raw)) return [];
  const out: SkippedEntry[] = [];
  for (const item of raw) {
    const parsed = skippedEntrySchema.safeParse(item);
    if (!parsed.success) continue;
    const name = parsed.data.name.trim();
    const reason = parsed.data.reason.trim();
    if (name && reason) out.push({ name, reason });
  }
  return out;
}

/** Regroupe par raison : groupes les plus nombreux d'abord (puis ordre alphabétique), noms triés. */
export function groupSkipped(entries: readonly SkippedEntry[]): SkippedGroup[] {
  const map = new Map<string, string[]>();
  for (const { name, reason } of entries) {
    const names = map.get(reason);
    if (names) names.push(name);
    else map.set(reason, [name]);
  }
  return [...map.entries()]
    .map(([reason, names]) => ({ reason, names: [...names].sort((a, b) => a.localeCompare(b, "fr")) }))
    .sort((a, b) => b.names.length - a.names.length || a.reason.localeCompare(b.reason, "fr"));
}
