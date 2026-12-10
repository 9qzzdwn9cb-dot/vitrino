"use server";

/**
 * Modules d'un site : le QG n'écrit JAMAIS site_config en base. Le backend valide, versionne
 * et revalide le site public : PUT /businesses/{slug}/modules/{key}.
 * Le message d'erreur renvoyé à l'écran est le `detail` du backend.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { getSiteLayout } from "@/lib/layout-server";
import { SECTION_VARIANTS } from "@/lib/layout-rules";
import { buildPutBody, isHttpsUrl, MODULE_KEYS, type ModuleKey } from "@/lib/modules";
import { reviewsParamsSchema } from "@/lib/reviews-page";
import { QUOTE_SERVICE_MAX_LENGTH, QUOTE_SERVICES_MAX } from "@/lib/quote-constants";
import {
  BANNER_KINDS,
  BANNER_TEXT_MAX,
  FAQ_ANSWER_MAX,
  FAQ_MAX_ITEMS,
  FAQ_QUESTION_MAX,
  isValidDate,
  parisToday,
  validateBanner,
} from "@/lib/site-extras";

const idSchema = z.uuid();
const keySchema = z.enum(MODULE_KEYS);
const dateSchema = z.string().refine(isValidDate, "Date invalide.");

const PARAMS_SCHEMAS: Record<ModuleKey, z.ZodType<Record<string, unknown>>> = {
  flash_banner: z.strictObject({
    text: z.string().trim().min(1).max(BANNER_TEXT_MAX),
    kind: z.enum(BANNER_KINDS),
    startsOn: dateSchema.nullish(),
    endsOn: dateSchema,
  }),
  faq: z.strictObject({
    items: z
      .array(
        z.strictObject({
          question: z.string().trim().min(1).max(FAQ_QUESTION_MAX),
          answer: z.string().trim().min(1).max(FAQ_ANSWER_MAX),
        }),
      )
      .max(FAQ_MAX_ITEMS),
  }),
  quote_request: z.strictObject({
    services: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(QUOTE_SERVICE_MAX_LENGTH)
          .refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), "Caractères de contrôle interdits."),
      )
      .max(QUOTE_SERVICES_MAX)
      .refine((list) => new Set(list).size === list.length, "Prestations en double."),
  }),
  booking_button: z.strictObject({ url: z.string().trim().max(500).refine(isHttpsUrl, "Le lien doit commencer par https://.").optional() }),
  gallery: z.strictObject({ variant: z.enum(SECTION_VARIANTS.gallery).optional() }),
  testimonials: z.strictObject({ variant: z.enum(SECTION_VARIANTS.testimonials).optional() }),
  reviews_page: reviewsParamsSchema,
  missed_call_net: z.strictObject({}),
  sub_pages: z.strictObject({}),
};

const inputSchema = z.object({ enabled: z.boolean(), params: z.record(z.string(), z.unknown()).optional() });

type PutResponse = { ok: boolean; revalidated?: boolean };

/** Allume/éteint un module, avec ses réglages si fournis (sinon ceux déjà stockés). */
export async function setModule(businessId: string, key: string, input: unknown): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const moduleKey = keySchema.safeParse(key);
  const body = inputSchema.safeParse(input);
  if (!id.success || !moduleKey.success || !body.success) return { ok: false, message: "Requête invalide." };

  let params: Record<string, unknown> | undefined;
  if (body.data.params !== undefined) {
    const parsed = PARAMS_SCHEMAS[moduleKey.data].safeParse(body.data.params);
    if (!parsed.success) return { ok: false, message: "Réglages invalides : vérifiez les champs et leurs longueurs." };
    params = parsed.data;
    if (moduleKey.data === "flash_banner") {
      const errors = validateBanner(
        { text: String(params.text), kind: params.kind as (typeof BANNER_KINDS)[number], startsOn: (params.startsOn as string | null | undefined) ?? null, endsOn: String(params.endsOn) },
        parisToday(),
      );
      if (errors.length > 0) return { ok: false, message: errors.join(" ") };
    }
  }

  const info = await getSiteLayout(id.data);
  if (!info) return { ok: false, message: "Site introuvable ou pas encore généré." };

  try {
    const result = await callApi<PutResponse>(`/businesses/${encodeURIComponent(info.slug)}/modules/${moduleKey.data}`, {
      method: "PUT",
      body: buildPutBody(body.data.enabled, params),
      admin: admin.email,
      timeoutMs: 30_000,
    });
    revalidatePath(`/commerces/${id.data}`);
    const what = body.data.enabled ? "Module enregistré" : "Module éteint";
    return {
      ok: true,
      message:
        result.revalidated === false
          ? `${what}, mais le site public peut mettre quelques instants à se mettre à jour.`
          : `${what} : le site est à jour.`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
  }
}
