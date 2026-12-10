"use server";

/**
 * Cadrage des photos : le QG n'écrit JAMAIS site_config en base. L'écriture (validation Pydantic,
 * version, revalidation) est faite par le backend : PUT /businesses/{slug}/focal-points.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { focalMapSchema, type FocalMap } from "@/lib/focal";
import { getSitePhotos } from "@/lib/focal-server";

const inputSchema = z.object({ businessId: z.uuid(), focalPoints: focalMapSchema });

export async function saveFocalPoints(businessId: string, focalPoints: FocalMap): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = inputSchema.safeParse({ businessId, focalPoints });
  if (!parsed.success) return { ok: false, message: "Cadrage invalide." };

  const info = await getSitePhotos(parsed.data.businessId);
  if (!info) return { ok: false, message: "Site introuvable ou sans photo." };

  const used = new Set(info.photos.map((p) => p.url));
  if (Object.keys(parsed.data.focalPoints).some((url) => !used.has(url))) {
    return { ok: false, message: "Une photo ne fait pas partie du site." };
  }

  try {
    const result = await callApi<{ ok: boolean; versionId?: string; revalidated?: boolean }>(
      `/businesses/${encodeURIComponent(info.slug)}/focal-points`,
      { method: "PUT", body: { focalPoints: parsed.data.focalPoints }, admin: admin.email, timeoutMs: 30_000 },
    );
    revalidatePath(`/commerces/${parsed.data.businessId}`);
    return {
      ok: true,
      message:
        result.revalidated === false
          ? "Cadrage enregistré, mais le site public peut mettre quelques instants à se mettre à jour."
          : "Cadrage enregistré : le site est à jour.",
    };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
  }
}
