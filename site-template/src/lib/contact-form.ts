import { z } from "zod";

import { CONTROL_EXCEPT_NEWLINES_RE, CONTROL_RE, EMAIL_RE, PHONE_RE } from "./quote-form.ts";

/**
 * Règles du formulaire de contact de la page d'accueil : EXACTEMENT celles de la RPC SQL
 * `submit_contact_request` (database/migrations/033_contact_requests.sql). Partagées par le
 * formulaire (attributs HTML) et la route POST /api/contact (validation serveur).
 */
export const CONTACT_LIMITS = {
  name: 80,
  business: 80,
  email: 254,
  messageMin: 10,
  messageMax: 1000,
} as const;

const optional = (value: string) => (value === "" ? undefined : value);

export const contactFormSchema = z
  .object({
    name: z.string().trim().min(1).max(CONTACT_LIMITS.name).refine((v) => !CONTROL_RE.test(v)),
    business: z
      .string()
      .trim()
      .transform(optional)
      .pipe(z.string().max(CONTACT_LIMITS.business).refine((v) => !CONTROL_RE.test(v)).optional()),
    phone: z.string().trim().transform(optional).pipe(z.string().regex(PHONE_RE).optional()),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .transform(optional)
      .pipe(z.string().max(CONTACT_LIMITS.email).regex(EMAIL_RE).optional()),
    message: z
      .string()
      .trim()
      .min(CONTACT_LIMITS.messageMin)
      .max(CONTACT_LIMITS.messageMax)
      .refine((v) => !CONTROL_EXCEPT_NEWLINES_RE.test(v)),
  })
  .refine((form) => form.phone !== undefined || form.email !== undefined, "téléphone ou e-mail requis");

export type ContactForm = z.infer<typeof contactFormSchema>;
