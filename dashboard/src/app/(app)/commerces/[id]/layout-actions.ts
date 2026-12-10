"use server";

/**
 * Mise en page v2 d'un site : le QG n'écrit JAMAIS site_config en base. L'écriture (validation
 * Pydantic, version, revalidation) est faite par le backend : PUT /businesses/{slug}/layout.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { getSiteLayout } from "@/lib/layout-server";
import { ARCHETYPES, COMPOSITIONS, MAX_SECTIONS, SECTION_TYPES, SECTION_VARIANTS, validateLayout, type SectionType } from "@/lib/layout-rules";

const inputSchema = z.object({
  businessId: z.uuid(),
  archetype: z.enum(ARCHETYPES),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(),
  composition: z.enum(COMPOSITIONS).nullable(),
  sections: z
    .array(
      z
        .object({
          type: z.enum(SECTION_TYPES as [SectionType, ...SectionType[]]),
          variant: z.string().max(40),
        })
        .refine((s) => (SECTION_VARIANTS[s.type] as readonly string[]).includes(s.variant), "Variante inconnue."),
    )
    .min(1)
    .max(MAX_SECTIONS),
});

export type LayoutInput = Omit<z.input<typeof inputSchema>, "businessId">;

export async function saveLayout(businessId: string, input: LayoutInput): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = inputSchema.safeParse({ businessId, ...input });
  if (!parsed.success) return { ok: false, message: "Mise en page invalide." };
  const { archetype, accentColor, composition, sections } = parsed.data;

  const info = await getSiteLayout(parsed.data.businessId);
  if (!info) return { ok: false, message: "Site introuvable ou pas encore généré." };

  const errors = validateLayout({ archetype, accentColor, composition, sections }, info.facts);
  if (errors.length > 0) return { ok: false, message: errors.join(" ") };

  try {
    const result = await callApi<{ ok: boolean; versionId?: string; revalidated?: boolean }>(
      `/businesses/${encodeURIComponent(info.slug)}/layout`,
      { method: "PUT", body: { archetype, accentColor, composition, sections }, admin: admin.email, timeoutMs: 30_000 },
    );
    revalidatePath(`/commerces/${parsed.data.businessId}`);
    return {
      ok: true,
      message:
        result.revalidated === false
          ? "Mise en page enregistrée, mais le site public peut mettre quelques instants à se mettre à jour."
          : "Mise en page enregistrée : le site est à jour.",
    };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
  }
}
