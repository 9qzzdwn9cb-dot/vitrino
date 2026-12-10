"use server";

/**
 * File d'approbation des messages de prospection (agent Outreach).
 * PENDING_APPROVAL -> (modifier) -> APPROVED -> EXECUTED (« envoyé depuis mon téléphone »), ou REJECTED.
 * Le lien de démo, la signature et la mention STOP sont recomposés côté serveur : l'admin ne
 * modifie que le corps, ces éléments obligatoires ne peuvent pas disparaître.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { env } from "@/lib/env";
import { draftBlockReason } from "@/lib/hunter-server";
import { OPT_OUT_RE } from "@/lib/opt-out";
import { getDraftInsights } from "@/lib/outreach";
import { composeMessage, defaultFooter, firstInvalidChar, isGsm7, MAX_SEGMENTS, smsSegments, toGsm7 } from "@/lib/sms";
import { adminDb } from "@/lib/supabase/admin";

const uuid = z.uuid();

function refresh(businessId?: string): void {
  revalidatePath("/messages");
  revalidatePath("/");
  revalidatePath("/pipeline");
  if (businessId) revalidatePath(`/commerces/${businessId}`);
}

type Payload = {
  body: string;
  message: string;
  demo_url: string;
  sender: string;
  footer?: string;
  to: string;
  channel: string;
};

async function getTask(taskId: string) {
  return adminDb()
    .from("agent_tasks")
    .select("id, status, business_id, payload")
    .eq("id", taskId)
    .eq("action_type", "SEND_MESSAGE")
    .maybeSingle();
}

/** Lance la rédaction des brouillons pour les commerces « Prêts à envoyer ». */
export async function launchOutreach(limit: number): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = z.coerce.number().int().min(1).max(20).safeParse(limit);
  if (!parsed.success) return { ok: false, message: "Nombre invalide (1 à 20)." };
  try {
    await callApi<{ job: Job }>("/missions/outreach", { method: "POST", body: { limit: parsed.data }, admin: admin.email });
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Lancement impossible." };
  }
  revalidatePath("/missions");
  return { ok: true, message: "Rédaction lancée : les brouillons arrivent dans quelques secondes (rechargez la page)." };
}

/**
 * Recompose et contrôle un message à partir du corps (mêmes règles que backend/agents/outreach.py::check_body).
 * La fin imposée (signature, source, STOP) est toujours ajoutée par le code.
 */
function buildMessage(rawBody: string, payload: Payload): { ok: true; body: string; message: string; segments: number; footer: string } | { ok: false; message: string } {
  const body = toGsm7(rawBody.replace(/\r\n/g, "\n").trim());
  if (body.length < 10) return { ok: false, message: "Texte trop court : 10 caractères minimum." };
  if (/https?:\/\/|www\.|\.fr\b|\.com\b/i.test(body)) return { ok: false, message: "Aucun lien : celui de la démo est ajouté automatiquement." };
  if (/\bSTOP\b/i.test(body)) return { ok: false, message: "La mention STOP est ajoutée automatiquement." };
  if (/\d+\s*(€|euros?\b)/i.test(body)) return { ok: false, message: "Aucun prix dans le message." };
  const footer = payload.footer ?? defaultFooter(payload.sender, env().BRAND_NAME);
  if (!/\bSTOP\b/.test(footer)) return { ok: false, message: "Fin de message obligatoire invalide." };
  const message = composeMessage(body, payload.demo_url, footer);
  const invalid = firstInvalidChar(message);
  if (invalid !== null || !isGsm7(message)) return { ok: false, message: `Caractère non autorisé dans un SMS standard : ${invalid ?? "?"}` };
  const segments = smsSegments(message);
  if (segments > MAX_SEGMENTS) return { ok: false, message: `Trop long : ${segments} SMS, ${MAX_SEGMENTS} maximum.` };
  return { ok: true, body, message, segments, footer };
}

/** Modifie le corps d'un brouillon non encore approuvé. */
export async function updateDraftBody(taskId: string, body: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(taskId).success || typeof body !== "string") return { ok: false, message: "Requête invalide." };
  const { data: task } = await getTask(taskId);
  if (!task || task.status !== "PENDING_APPROVAL") return { ok: false, message: "Brouillon introuvable ou déjà approuvé." };
  const payload = task.payload as Payload;
  const built = buildMessage(body, payload);
  if (!built.ok) return built;
  const { error } = await adminDb()
    .from("agent_tasks")
    .update({ payload: { ...payload, body: built.body, message: built.message, segments: built.segments, footer: built.footer, edited: true, ...(built.body !== payload.body ? { accent_warnings: [] } : {}) } })
    .eq("id", taskId)
    .eq("status", "PENDING_APPROVAL");
  if (error) return { ok: false, message: "Échec de l'enregistrement." };
  refresh();
  return { ok: true, message: "Brouillon modifié." };
}

async function transition(taskId: string, from: string[], to: string, okMessage: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(taskId).success) return { ok: false, message: "Requête invalide." };
  const { data, error } = await adminDb()
    .from("agent_tasks")
    .update({ status: to })
    .eq("id", taskId)
    .eq("action_type", "SEND_MESSAGE")
    .in("status", from)
    .select("business_id");
  if (error) return { ok: false, message: "Échec, réessayez." };
  if (!data.length) return { ok: false, message: "Message introuvable ou déjà traité." };
  refresh(data[0].business_id);
  return { ok: true, message: okMessage };
}

/**
 * Approbation d'un brouillon (sans contrôle d'accès ni revalidation : à appeler après requireAdmin()).
 * Le message est recomposé et recontrôlé côté serveur (jamais confiance au bouton), puis enregistré tel qu'il partira.
 * Avec `requireNoAlerts` (validation par lot), un site avec une alerte de pré-contrôle est refusé.
 */
type Insights = Awaited<ReturnType<typeof getDraftInsights>>;

async function approveOne(
  taskId: string,
  requireNoAlerts: boolean,
  preloaded?: Insights,
): Promise<(ActionResult & { businessId?: string })> {
  if (!uuid.safeParse(taskId).success) return { ok: false, message: "Requête invalide." };
  const { data: task } = await getTask(taskId);
  if (!task || task.status !== "PENDING_APPROVAL") return { ok: false, message: "Brouillon introuvable ou déjà approuvé." };
  const payload = task.payload as Payload;
  const blocked = await draftBlockReason(task.business_id, payload.to ?? null);
  if (blocked) return { ok: false, message: `Impossible d'approuver : ${blocked}` };
  if (requireNoAlerts) {
    // Contrôle par tâche : l'identifiant du commerce vient de la tâche relue ici, jamais du client.
    let alerts: string[];
    try {
      const insights = preloaded ?? (await getDraftInsights([task.business_id]));
      alerts = insights.get(task.business_id)?.alerts ?? ["Site introuvable"];
    } catch {
      alerts = ["Vérification du site impossible"];
    }
    if (alerts.length) return { ok: false, message: `Alerte à relire : ${alerts.join(", ")}.` };
  }
  const built = buildMessage(payload.body ?? "", payload);
  if (!built.ok) return { ok: false, message: `Impossible d'approuver : ${built.message} Modifiez le texte.` };
  const { data, error } = await adminDb()
    .from("agent_tasks")
    .update({ status: "APPROVED", payload: { ...payload, body: built.body, message: built.message, segments: built.segments, footer: built.footer } })
    .eq("id", taskId)
    .eq("action_type", "SEND_MESSAGE")
    .eq("status", "PENDING_APPROVAL")
    .select("business_id");
  if (error) return { ok: false, message: "Échec, réessayez." };
  if (!data.length) return { ok: false, message: "Message introuvable ou déjà traité." };
  return { ok: true, message: "Message approuvé : vous pouvez l'envoyer depuis votre téléphone.", businessId: data[0].business_id };
}

export async function approveDraft(taskId: string): Promise<ActionResult> {
  await requireAdmin();
  const result = await approveOne(taskId, false);
  if (result.ok) refresh(result.businessId);
  return result.ok ? { ok: true, message: result.message } : { ok: false, message: result.message };
}

export type BatchResult = { ok: boolean; message: string; approved: number; skipped: number };

const approveBatchSchema = z.array(z.uuid()).min(1).max(50);

/**
 * Validation par lot : approuve les brouillons sans blocage ni alerte de pré-contrôle (revérifiés ici pour chaque tâche).
 * N'envoie rien : l'envoi reste manuel.
 */
export async function approveDrafts(taskIds: string[]): Promise<BatchResult> {
  await requireAdmin();
  const parsed = approveBatchSchema.safeParse(taskIds);
  if (!parsed.success) return { ok: false, message: "Requête invalide (1 à 50 brouillons).", approved: 0, skipped: 0 };
  const ids = [...new Set(parsed.data)];
  // Alertes de pré-contrôle lues UNE seule fois pour tout le lot ; échec de lecture : tout le lot est ignoré.
  let insights: Insights;
  try {
    const { data: tasks, error } = await adminDb().from("agent_tasks").select("business_id").in("id", ids).eq("action_type", "SEND_MESSAGE");
    if (error) throw error;
    insights = await getDraftInsights([...new Set(tasks.map((t) => t.business_id))]);
  } catch {
    return { ok: false, message: "Vérification des sites impossible : aucun message approuvé.", approved: 0, skipped: ids.length };
  }
  let approved = 0;
  let skipped = 0;
  for (const id of ids) {
    const result = await approveOne(id, true, insights);
    if (result.ok) approved += 1;
    else skipped += 1;
  }
  refresh();
  const message =
    skipped === 0
      ? `${approved} message${approved > 1 ? "s" : ""} approuvé${approved > 1 ? "s" : ""}.`
      : `${approved} approuvé${approved > 1 ? "s" : ""}, ${skipped} ignoré${skipped > 1 ? "s" : ""} (blocage, alerte ou déjà traité).`;
  return { ok: approved > 0, message, approved, skipped };
}

export async function rejectDraft(taskId: string): Promise<ActionResult> {
  return transition(taskId, ["PENDING_APPROVAL", "APPROVED"], "REJECTED", "Message rejeté.");
}

/** À cliquer APRÈS l'envoi depuis le téléphone : journalise le message dans l'historique du commerce. */
export async function markSent(taskId: string, channel: "SMS"): Promise<ActionResult> {
  await requireAdmin();
  // Premier contact : SMS uniquement. Les règles WhatsApp (Meta) exigent l'accord préalable du destinataire ;
  // WhatsApp ne sert qu'une fois que le commerçant a répondu.
  if (!uuid.safeParse(taskId).success || channel !== "SMS") {
    return { ok: false, message: "Requête invalide." };
  }
  const db = adminDb();
  const { data: task } = await getTask(taskId);
  if (!task || task.status !== "APPROVED") return { ok: false, message: "Message non approuvé ou déjà marqué envoyé." };
  const blocked = await draftBlockReason(task.business_id, (task.payload as Payload).to ?? null);
  if (blocked) return { ok: false, message: `Envoi refusé : ${blocked}` };
  const { data, error } = await db
    .from("agent_tasks")
    .update({ status: "EXECUTED" })
    .eq("id", taskId)
    .eq("action_type", "SEND_MESSAGE")
    .eq("status", "APPROVED") // seul un message approuvé peut être marqué envoyé (une seule fois)
    .select("business_id, payload");
  if (error) return { ok: false, message: "Échec, réessayez." };
  if (!data.length) return { ok: false, message: "Message non approuvé ou déjà marqué envoyé." };

  const { business_id: businessId, payload } = data[0] as { business_id: string; payload: Payload };
  const { error: logError } = await db
    .from("messages")
    .insert({ business_id: businessId, direction: "OUTBOUND", channel, content: payload.message });
  refresh(businessId);
  if (logError) {
    console.error("[dashboard] markSent : journalisation impossible", logError);
    return { ok: false, message: "SMS marqué envoyé, mais l'historique n'a pas pu être enregistré : ajoutez-le à la main." };
  }
  return { ok: true, message: "Envoi enregistré dans l'historique du commerce." };
}

/** Saisie d'une réponse reçue sur le téléphone (ex. « STOP » : le commerce ne sera plus jamais recontacté). */
export async function recordReply(businessId: string, channel: "SMS" | "WHATSAPP", content: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !["SMS", "WHATSAPP"].includes(channel) || typeof content !== "string") {
    return { ok: false, message: "Requête invalide." };
  }
  const text = content.trim();
  if (!text || text.length > 2000) return { ok: false, message: "Réponse vide ou trop longue." };
  const { error } = await adminDb()
    .from("messages")
    .insert({ business_id: businessId, direction: "INBOUND", channel, content: text });
  if (error) return { ok: false, message: "Échec de l'enregistrement." };

  // Opposition : plus aucun message pour ce commerce (brouillons annulés ; l'agent l'exclura ensuite).
  if (OPT_OUT_RE.test(text)) {
    await adminDb()
      .from("agent_tasks")
      .update({ status: "REJECTED" })
      .eq("business_id", businessId)
      .eq("action_type", "SEND_MESSAGE")
      .in("status", ["PENDING_APPROVAL", "APPROVED"]);
    refresh(businessId);
    return { ok: true, message: "STOP enregistré : ce commerce ne sera plus jamais contacté." };
  }
  refresh(businessId);
  return { ok: true, message: "Réponse enregistrée." };
}
