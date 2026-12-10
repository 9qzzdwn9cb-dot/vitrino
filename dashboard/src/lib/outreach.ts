import "server-only";

import { readAccentWarnings } from "@/lib/accent-warnings";
import { env } from "@/lib/env";
import { preflightAlerts } from "@/lib/preflight";
import { defaultFooter } from "@/lib/sms";
import { adminDb } from "@/lib/supabase/admin";

export type DraftStatus = "PENDING_APPROVAL" | "APPROVED";

export type OutreachDraft = {
  taskId: string;
  status: DraftStatus;
  businessId: string;
  businessName: string;
  slug: string;
  city: string | null;
  /** Numéro E.164 du commerce (destinataire). */
  to: string;
  /** Partie rédigée (modifiable) ; le lien, la signature et STOP sont ajoutés automatiquement. */
  body: string;
  /** Message complet tel qu'il sera envoyé. */
  message: string;
  demoUrl: string;
  /** Fin imposée (signature, source, STOP), écrite par le backend. */
  footer: string;
  /** Accents manquants repérés par le backend (« pret → prêt »), vide si aucun ou ancien brouillon. */
  accentWarnings: string[];
  /** Le fondateur a déjà modifié le texte rédigé par l'agent. */
  edited: boolean;
  createdAt: string;
};

export type BusinessMessage = {
  id: string;
  direction: "OUTBOUND" | "INBOUND";
  channel: "SMS" | "WHATSAPP" | "EMAIL";
  content: string;
  createdAt: string;
};

type TaskRow = {
  id: string;
  status: DraftStatus;
  business_id: string;
  payload: { to: string; body: string; message: string; demo_url: string; sender?: string; footer?: string; accent_warnings?: unknown; edited?: boolean };
  created_at: string;
  businesses: { name: string; slug: string; city: string | null } | null;
};

/** Brouillons à relire (PENDING_APPROVAL) et messages approuvés pas encore envoyés (APPROVED). */
export async function listDrafts(): Promise<OutreachDraft[]> {
  const { data, error } = await adminDb()
    .from("agent_tasks")
    .select("id, status, business_id, payload, created_at, businesses(name, slug, city:raw_data->>city)")
    .eq("action_type", "SEND_MESSAGE")
    .in("status", ["PENDING_APPROVAL", "APPROVED"])
    .order("created_at");
  if (error) throw new Error(`Lecture des brouillons impossible : ${error.message}`);
  return (data as unknown as TaskRow[]).map((t) => ({
    taskId: t.id,
    status: t.status,
    businessId: t.business_id,
    businessName: t.businesses?.name ?? "Commerce supprimé",
    slug: t.businesses?.slug ?? "",
    city: t.businesses?.city ?? null,
    to: t.payload.to,
    body: t.payload.body,
    message: t.payload.message,
    demoUrl: t.payload.demo_url,
    footer: t.payload.footer ?? defaultFooter(t.payload.sender ?? "", env().BRAND_NAME),
    accentWarnings: readAccentWarnings(t.payload.accent_warnings),
    edited: t.payload.edited === true,
    createdAt: t.created_at,
  }));
}

/** Historique des échanges avec un commerce (envoyés et réponses saisies). */
export async function listBusinessMessages(businessId: string): Promise<BusinessMessage[]> {
  const { data, error } = await adminDb()
    .from("messages")
    .select("id, direction, channel, content, created_at")
    .eq("business_id", businessId)
    .order("created_at");
  if (error) throw new Error(`Lecture des messages impossible : ${error.message}`);
  return data.map((m) => ({ id: m.id, direction: m.direction, channel: m.channel, content: m.content, createdAt: m.created_at }));
}

export type DraftInsight = { score: number | null; alerts: string[] };

/**
 * Score de vendabilité et alertes de pré-contrôle du site (lecture du site_config) par commerce.
 * Par paquets de 50 identifiants (limite d'URL et plafond PostgREST de 1000 lignes respectés).
 * Commerce absent de la lecture : score nul et alerte « Site introuvable » (échec fermé).
 */
export async function getDraftInsights(businessIds: string[]): Promise<Map<string, DraftInsight>> {
  const out = new Map<string, DraftInsight>();
  const ids = [...new Set(businessIds)];
  for (let i = 0; i < ids.length; i += 50) {
    const { data, error } = await adminDb()
      .from("businesses")
      .select("id, sellability_score, site_config")
      .in("id", ids.slice(i, i + 50))
      .order("id");
    if (error) throw new Error(`Lecture des sites impossible : ${error.message}`);
    for (const r of data as unknown as { id: string; sellability_score: number | null; site_config: unknown }[]) {
      out.set(r.id, {
        score: typeof r.sellability_score === "number" ? r.sellability_score : null,
        alerts: preflightAlerts(r.site_config),
      });
    }
  }
  for (const id of ids) if (!out.has(id)) out.set(id, { score: null, alerts: ["Site introuvable"] });
  return out;
}
