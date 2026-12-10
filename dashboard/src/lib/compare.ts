import { z } from "zod";

/** Comparateur ancien site / démo : forme de la réponse de POST /businesses/{slug}/old-site-audit. */

export const MAX_SCREENSHOT_CHARS = 300_000;
const SCREENSHOT_RE = /^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/** Capture acceptée seulement si elle est une image base64 jpeg/webp de taille raisonnable ; sinon null. */
export function safeScreenshot(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_SCREENSHOT_CHARS) return null;
  return SCREENSHOT_RE.test(value) ? value : null;
}

const oldSiteSchema = z
  .object({
    url: z.string(),
    score: z.number().int(),
    unreachable: z.boolean(),
    screenshot: z.unknown().transform(safeScreenshot),
    lcpSeconds: z.number().nullable(),
    pageWeightKb: z.number().nullable(),
    mobileViewport: z.boolean().nullable(),
    https: z.boolean(),
  })
  .strict();

export const compareSchema = z
  .object({
    measuredAt: z.string(),
    huntScore: z.number().int().nullable(),
    oldSite: oldSiteSchema.nullable(),
    demo: z
      .object({ url: z.string(), measurable: z.boolean(), score: z.number().int().nullable() })
      .strict(),
    findings: z.array(z.object({ side: z.enum(["old", "demo"]), kind: z.string(), text: z.string() }).strict()),
    shareText: z.string(),
  })
  .strict();

export type CompareResult = z.infer<typeof compareSchema>;

/** Message lisible pour une erreur du backend (429 : délai restant en minutes, arrondi au-dessus). */
export function compareErrorMessage(status: number, detail: unknown): string {
  if (status === 429) {
    const raw =
      detail && typeof detail === "object" && "retryAfterSeconds" in detail
        ? Number((detail as { retryAfterSeconds: unknown }).retryAfterSeconds)
        : NaN;
    const minutes = Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.ceil(raw / 60)) : null;
    return minutes ? `Nouvelle mesure possible dans ${minutes} min.` : "Nouvelle mesure possible dans quelques minutes.";
  }
  if (status === 503) return "La clé PageSpeed est manquante côté serveur : mesure impossible.";
  if (status === 502) return "Google PageSpeed n'a pas répondu. Réessayez dans un instant.";
  if (status === 409) return "Aucun site généré pour ce commerce : rien à comparer.";
  if (status === 404) return "Commerce introuvable.";
  return "Mesure impossible pour le moment.";
}
