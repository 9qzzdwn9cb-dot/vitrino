"use server";

/**
 * Bandeau d'annonce et FAQ d'un site : comme la mise en page, le QG n'écrit JAMAIS site_config
 * en base. Le backend valide (Pydantic), versionne et revalide le site public :
 *   PUT /businesses/{slug}/flash-banner, PUT /businesses/{slug}/faq,
 *   GET /businesses/{slug}/faq/suggestion (pré-remplissage, aucune écriture).
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { getSiteLayout } from "@/lib/layout-server";
import {
  BANNER_KINDS,
  BANNER_TEXT_MAX,
  FAQ_ANSWER_MAX,
  FAQ_MAX_ITEMS,
  FAQ_QUESTION_MAX,
  isValidDate,
  parisToday,
  validateBanner,
  type FaqItem,
} from "@/lib/site-extras";
import { REVIEWS_MAX_CHOSEN } from "@/lib/reviews-choice";

const idSchema = z.uuid();

const dateSchema = z.string().refine(isValidDate, "Date invalide.");

const bannerSchema = z
  .object({
    text: z.string().trim().min(1).max(BANNER_TEXT_MAX),
    kind: z.enum(BANNER_KINDS),
    startsOn: dateSchema.nullable(),
    endsOn: dateSchema,
  })
  .nullable();

const faqItemSchema = z.object({
  question: z.string().trim().min(1).max(FAQ_QUESTION_MAX),
  answer: z.string().trim().min(1).max(FAQ_ANSWER_MAX),
});
const faqSchema = z.array(faqItemSchema).max(FAQ_MAX_ITEMS);

type WriteResponse = { ok: boolean; versionId?: string; revalidated?: boolean };

/** Le site doit exister et être en mise en page v2 ; renvoie le slug relu côté serveur. */
async function v2Slug(businessId: string, allowV1 = false): Promise<{ slug: string } | { error: string }> {
  const info = await getSiteLayout(businessId);
  if (!info) return { error: "Site introuvable ou pas encore généré." };
  // Le retrait d'un bandeau reste permis sur un site v1 (le backend refuse seulement l'ajout).
  if (!info.layout && !allowV1) return { error: "Passez d'abord le site en v2." };
  return { slug: info.slug };
}

function fail(error: unknown): ActionResult {
  return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
}

export async function saveFlashBanner(businessId: string, banner: unknown): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const parsed = bannerSchema.safeParse(banner);
  if (!id.success || !parsed.success) return { ok: false, message: "Bandeau invalide." };

  if (parsed.data) {
    const errors = validateBanner(parsed.data, parisToday());
    if (errors.length > 0) return { ok: false, message: errors.join(" ") };
  }

  const target = await v2Slug(id.data, parsed.data === null);
  if ("error" in target) return { ok: false, message: target.error };

  try {
    const result = await callApi<WriteResponse>(`/businesses/${encodeURIComponent(target.slug)}/flash-banner`, {
      method: "PUT",
      body: { banner: parsed.data },
      admin: admin.email,
      timeoutMs: 30_000,
    });
    revalidatePath(`/commerces/${id.data}`);
    const what = parsed.data ? "Bandeau enregistré" : "Bandeau retiré";
    return {
      ok: true,
      message:
        result.revalidated === false
          ? `${what}, mais le site public peut mettre quelques instants à se mettre à jour.`
          : `${what} : le site est à jour.`,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function saveFaq(businessId: string, items: unknown): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const parsed = faqSchema.safeParse(items);
  if (!id.success || !parsed.success) return { ok: false, message: "FAQ invalide (champs vides ou trop longs)." };

  const target = await v2Slug(id.data);
  if ("error" in target) return { ok: false, message: target.error };

  try {
    const result = await callApi<WriteResponse>(`/businesses/${encodeURIComponent(target.slug)}/faq`, {
      method: "PUT",
      body: { items: parsed.data },
      admin: admin.email,
      timeoutMs: 30_000,
    });
    revalidatePath(`/commerces/${id.data}`);
    return {
      ok: true,
      message:
        result.revalidated === false
          ? "FAQ enregistrée, mais le site public peut mettre quelques instants à se mettre à jour."
          : "FAQ enregistrée : le site est à jour.",
    };
  } catch (error) {
    return fail(error);
  }
}

const reviewPicksSchema = z
  .array(z.object({ id: z.number().int().min(0).max(49), text: z.string().max(2000) }).strict())
  .max(REVIEWS_MAX_CHOSEN)
  .refine((picks) => new Set(picks.map((p) => p.id)).size === picks.length, "Avis en double.");

/** Avis affichés : numéro de l'avis Google + texte vu (contrôle seulement : le backend refuse si l'avis a changé et
 * recopie lui-même le texte de raw_data, mot pour mot). */
export async function saveFeaturedReviews(businessId: string, picks: unknown): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const parsed = reviewPicksSchema.safeParse(picks);
  if (!id.success || !parsed.success) return { ok: false, message: `Choix invalide (${REVIEWS_MAX_CHOSEN} avis différents au plus).` };

  const target = await v2Slug(id.data, true); // les avis s'affichent aussi sur un site v1
  if ("error" in target) return { ok: false, message: target.error };

  try {
    const result = await callApi<WriteResponse>(`/businesses/${encodeURIComponent(target.slug)}/reviews`, {
      method: "PUT",
      body: { reviews: parsed.data },
      admin: admin.email,
      timeoutMs: 30_000,
    });
    revalidatePath(`/commerces/${id.data}`);
    const what = parsed.data.length === 0 ? "Avis retirés du site" : "Avis enregistrés";
    return {
      ok: true,
      message:
        result.revalidated === false
          ? `${what}, mais le site public peut mettre quelques instants à se mettre à jour.`
          : `${what} : le site est à jour.`,
    };
  } catch (error) {
    return fail(error);
  }
}

export type FaqSuggestion = { ok: true; items: FaqItem[] } | { ok: false; message: string };

/** Propose des questions à partir des données du commerce. N'écrit rien. */
export async function suggestFaq(businessId: string): Promise<FaqSuggestion> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  if (!id.success) return { ok: false, message: "Requête invalide." };

  const target = await v2Slug(id.data);
  if ("error" in target) return { ok: false, message: target.error };

  try {
    const result = await callApi<{ items?: unknown }>(`/businesses/${encodeURIComponent(target.slug)}/faq/suggestion`, {
      method: "GET",
      admin: admin.email,
      timeoutMs: 30_000,
    });
    // Les éléments hors limites sont écartés plutôt que tronqués (jamais de phrase coupée).
    const items = (Array.isArray(result.items) ? result.items : [])
      .map((item) => faqItemSchema.safeParse(item))
      .flatMap((r) => (r.success ? [r.data] : []))
      .slice(0, FAQ_MAX_ITEMS);
    if (items.length === 0) return { ok: false, message: "Aucune suggestion disponible pour ce commerce." };
    return { ok: true, items };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Suggestion impossible." };
  }
}
