/** Bac à sable des consignes d'agent : schémas de la réponse du backend et petites règles pures (testables). */
import { z } from "zod";

export const SANDBOX_AGENTS = ["OUTREACH", "COPYWRITER", "CONCIERGE"] as const;
export type SandboxAgent = (typeof SANDBOX_AGENTS)[number];

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const REQUEST_MIN = 3;
export const REQUEST_MAX = 2000;

export function isSandboxAgent(name: unknown): name is SandboxAgent {
  return typeof name === "string" && (SANDBOX_AGENTS as readonly string[]).includes(name);
}

export function requestRequired(agent: SandboxAgent): boolean {
  return agent === "CONCIERGE";
}

const ESTIMATE_CENTS: Record<SandboxAgent, string> = { OUTREACH: "1", COPYWRITER: "8", CONCIERGE: "1,2" };

export function estimateLabel(agent: SandboxAgent): string {
  return `≈ ${ESTIMATE_CENTS[agent]} ct`;
}

/** Coût réel en dollars du backend, affiché en centimes (« 0,8 ct »). */
export function costLabel(costUsd: number): string {
  const cents = Math.round(costUsd * 1000) / 10;
  return `${String(cents).replace(".", ",")} ct`;
}

/** Segments SMS GSM-7 : 160 d'un seul bloc, sinon 153 par segment. */
export function smsSegments(length: number): number {
  if (length <= 160) return 1;
  return Math.ceil(length / 153);
}

export function normalizeInstructions(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export function sameInstructions(a: string, b: string): boolean {
  return normalizeInstructions(a) === normalizeInstructions(b);
}

/** Adoption possible : essai réussi côté consigne d'essai et texte inchangé depuis l'essai. */
export function canAdopt(input: { testedInstructions: string | null; candidateOk: boolean; currentText: string }): boolean {
  if (input.testedInstructions === null || !input.candidateOk) return false;
  return sameInstructions(input.testedInstructions, input.currentText);
}

export const outreachOutputSchema = z.object({
  angle: z.string(),
  message: z.string(),
  body: z.string(),
  warnings: z.array(z.string()),
  length: z.number().int().nonnegative(),
});

export const copywriterOutputSchema = z.object({
  headline: z.string(),
  subheadline: z.string(),
  cta_text: z.string(),
  services: z.array(z.object({ name: z.string(), price: z.string().nullable(), description: z.string().nullable() })),
  faq: z.array(z.object({ question: z.string(), answer: z.string() })),
  cliches: z.array(z.string()),
  attempts: z.number().int().nonnegative(),
});

export const conciergeOutputSchema = z.object({
  summary: z.string(),
  changes: z.array(z.string()),
  unsupported: z.array(z.string()),
});

const errorsSchema = z.object({ current: z.string().nullable(), candidate: z.string().nullable() });

function responseSchema<T extends z.ZodType>(agent: SandboxAgent, output: T) {
  return z.object({
    agent: z.literal(agent),
    current: output.nullable(),
    candidate: output.nullable(),
    errors: errorsSchema,
    cost_usd: z.number().nonnegative(),
  });
}

export const outreachResponseSchema = responseSchema("OUTREACH", outreachOutputSchema);
export const copywriterResponseSchema = responseSchema("COPYWRITER", copywriterOutputSchema);
export const conciergeResponseSchema = responseSchema("CONCIERGE", conciergeOutputSchema);

export const sandboxResponseSchema = z.discriminatedUnion("agent", [
  outreachResponseSchema,
  copywriterResponseSchema,
  conciergeResponseSchema,
]);

export type SandboxResponse = z.infer<typeof sandboxResponseSchema>;
export type OutreachOutput = z.infer<typeof outreachOutputSchema>;
export type CopywriterOutput = z.infer<typeof copywriterOutputSchema>;
export type ConciergeOutput = z.infer<typeof conciergeOutputSchema>;

/** Message pour un échec du backend ; « budget » est testé avant le code 429 (Patientez…). */
export function sandboxErrorMessage(status: number, backendMessage: string): string {
  if (/budget/i.test(backendMessage)) return backendMessage;
  switch (status) {
    case 429:
      return "Patientez quelques secondes.";
    case 504:
      return "Délai dépassé, réessayez.";
    case 502:
      return backendMessage || "Les deux essais ont échoué, réessayez.";
    case 401:
      return "Session refusée par le backend.";
    case 404:
      return "Commerce inconnu du backend.";
    case 413:
      return "Requête trop volumineuse.";
    default:
      return backendMessage || "Essai impossible pour le moment.";
  }
}
