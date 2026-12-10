import { z } from "zod";

/**
 * Règles du formulaire de devis : EXACTEMENT celles de la RPC SQL `submit_quote_request`
 * (database/migrations/012_quote_requests.sql). Partagées par le formulaire (attributs HTML)
 * et la route POST /api/devis (validation serveur).
 */
export const QUOTE_LIMITS = {
  name: 80,
  email: 254,
  service: 60,
  messageMin: 10,
  messageMax: 1000,
} as const;

export const PHONE_RE = /^\+?[0-9 .()-]{6,20}$/;
/** Équivalent de la regex SQL `^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$`. */
export const EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
/** Valeur de l'attribut HTML `pattern` du champ téléphone (échappée pour les modes `u` et `v`). */
export const PHONE_HTML_PATTERN = "\\+?[0-9 .\\(\\)\\-]{6,20}";

export const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
export const CONTROL_EXCEPT_NEWLINES_RE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

const optional = (value: string) => (value === "" ? undefined : value);

export const quoteFormSchema = z
  .object({
    name: z.string().trim().min(1).max(QUOTE_LIMITS.name).refine((v) => !CONTROL_RE.test(v)),
    phone: z.string().trim().transform(optional).pipe(z.string().regex(PHONE_RE).optional()),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .transform(optional)
      .pipe(z.string().max(QUOTE_LIMITS.email).regex(EMAIL_RE).optional()),
    service: z
      .string()
      .trim()
      .transform(optional)
      .pipe(z.string().max(QUOTE_LIMITS.service).refine((v) => !CONTROL_RE.test(v)).optional()),
    message: z
      .string()
      .trim()
      .min(QUOTE_LIMITS.messageMin)
      .max(QUOTE_LIMITS.messageMax)
      .refine((v) => !CONTROL_EXCEPT_NEWLINES_RE.test(v)),
  })
  .refine((form) => form.phone !== undefined || form.email !== undefined, "téléphone ou e-mail requis");

