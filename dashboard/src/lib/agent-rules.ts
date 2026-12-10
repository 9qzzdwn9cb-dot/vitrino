/** Ajout d'une règle d'une phrase aux consignes durables d'un agent (module pur, sans accès base). */

export const MIN_RULE_LENGTH = 3;
export const MAX_RULE_LENGTH = 300;

export type AppendRuleResult = { ok: true; instructions: string } | { ok: false; reason: string };

/** Trim, espaces multiples réduits, puce ou tiret initial retiré. */
export function normalizeRule(rule: string): string {
  return rule
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:[-–—•*]\s*)+/, "")
    .trim();
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function appendRule(current: string | null, rule: string, max = 4000): AppendRuleResult {
  const clean = normalizeRule(rule);
  if (clean.length < MIN_RULE_LENGTH) return { ok: false, reason: `Règle trop courte (${MIN_RULE_LENGTH} caractères minimum).` };
  if (clean.length > MAX_RULE_LENGTH) return { ok: false, reason: `Règle trop longue (${MAX_RULE_LENGTH} caractères maximum).` };

  const base = (current ?? "").trimEnd();
  const target = fold(clean);
  const duplicate = base.split("\n").some((line) => fold(line.trim().replace(/^[-–—•*]\s*/, "")) === target);
  if (duplicate) return { ok: false, reason: "Règle déjà présente." };

  const line = `- ${clean}`;
  const instructions = base.trim() === "" ? line : `${base}\n${line}`;
  if (instructions.length > max) {
    return { ok: false, reason: `Consignes trop longues : le maximum de ${max} caractères serait dépassé. Condensez les consignes de l'agent.` };
  }
  return { ok: true, instructions };
}
