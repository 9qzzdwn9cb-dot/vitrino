import "server-only";

import { buildSitePhotos, readFocalPoints, type FocalMap, type SitePhoto } from "@/lib/focal";
import { adminDb } from "@/lib/supabase/admin";

export type SitePhotosInfo = { slug: string; photos: SitePhoto[]; focalPoints: FocalMap };

/** Lecture serveur tolérante : site absent ou illisible = null. Le QG n'écrit jamais site_config. */
export async function getSitePhotos(businessId: string): Promise<SitePhotosInfo | null> {
  const { data, error } = await adminDb().from("businesses").select("slug, site_config").eq("id", businessId).maybeSingle();
  if (error || !data) return null;
  const photos = buildSitePhotos(data.site_config);
  if (photos.length === 0) return null;
  return { slug: data.slug as string, photos, focalPoints: readFocalPoints(data.site_config, photos) };
}
