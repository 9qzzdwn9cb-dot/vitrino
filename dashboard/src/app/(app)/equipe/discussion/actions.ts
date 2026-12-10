"use server";

/**
 * Discussion avec les agents. Les réponses sont produites par le backend (POST /chat).
 * Une PROPOSITION d'agent (consigne ou mission) n'est exécutée que par applyProposal,
 * c'est-à-dire par un clic explicite de l'admin.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { MAX_INSTRUCTIONS_LENGTH } from "@/lib/agents";
import { ApiError, callApi, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { THREAD_KEY_RE, type Proposal } from "@/lib/chat";
import { adminDb } from "@/lib/supabase/admin";
import { huntSchema } from "@/lib/validation";

function refresh(): void {
  revalidatePath("/equipe", "layout");
  revalidatePath("/missions");
}

/** Envoie un message au fil ; attend les réponses des agents (jusqu'à ~1 minute). */
export async function sendChatMessage(threadKey: string, message: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (typeof threadKey !== "string" || typeof message !== "string") return { ok: false, message: "Requête invalide." };
  const text = message.trim();
  if (!THREAD_KEY_RE.test(threadKey)) return { ok: false, message: "Discussion invalide." };
  if (!text || text.length > 4000) return { ok: false, message: "Message vide ou trop long (4 000 caractères max)." };

  try {
    const result = await callApi<{ replies: unknown[]; cost_usd: number }>("/chat", {
      method: "POST",
      body: { thread_key: threadKey, message: text },
      admin: admin.email,
      timeoutMs: 90_000,
    });
    refresh();
    return { ok: true, message: `${result.replies.length} réponse(s) · ${result.cost_usd.toFixed(4)} $` };
  } catch (error) {
    refresh(); // le message de l'admin a pu être enregistré avant l'erreur
    if (error instanceof ApiError) return { ok: false, message: error.message };
    console.error("[dashboard] sendChatMessage :", error);
    return { ok: false, message: "Erreur inattendue, voir les logs." };
  }
}

/** Passe une proposition PENDING -> status, de façon atomique (un seul clic gagnant). */
async function claim(messageId: string, status: "APPLIED" | "DISMISSED") {
  return adminDb()
    .from("agent_messages")
    .update({ proposal_status: status })
    .eq("id", messageId)
    .eq("proposal_status", "PENDING")
    .select("id, agent_name, proposal")
    .maybeSingle();
}

async function release(messageId: string): Promise<void> {
  await adminDb().from("agent_messages").update({ proposal_status: "PENDING" }).eq("id", messageId);
}

/** Applique la proposition d'un message : nouvelles consignes de l'agent, ou lancement d'une mission Hunter. */
export async function applyProposal(messageId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!z.uuid().safeParse(messageId).success) return { ok: false, message: "Requête invalide." };

  const { data: message, error } = await claim(messageId, "APPLIED");
  if (error) {
    console.error("[dashboard] applyProposal :", error);
    return { ok: false, message: "Échec, réessayez." };
  }
  if (!message?.proposal) return { ok: false, message: "Proposition introuvable ou déjà traitée." };
  const proposal = message.proposal as Proposal;

  if (proposal.type === "INSTRUCTIONS") {
    // Un agent ne peut modifier QUE ses propres consignes.
    const valid =
      proposal.agent_name === message.agent_name &&
      typeof proposal.instructions === "string" &&
      proposal.instructions.trim().length <= MAX_INSTRUCTIONS_LENGTH;
    if (!valid) {
      await release(messageId);
      return { ok: false, message: "Proposition de consignes invalide." };
    }
    const { data: agent, error: updateError } = await adminDb()
      .from("agents")
      .update({
        instructions: proposal.instructions.trim(),
        instructions_updated_by: `${admin.email} (proposé par ${message.agent_name})`,
      })
      .eq("name", message.agent_name)
      .select("display_name")
      .maybeSingle();
    if (updateError || !agent) {
      await release(messageId);
      return { ok: false, message: "Impossible d'enregistrer les consignes." };
    }
    refresh();
    return { ok: true, message: `Consignes de ${agent.display_name} mises à jour (versionnées).` };
  }

  if (proposal.type === "HUNT" && message.agent_name === "HUNTER") {
    const params = huntSchema.safeParse(proposal);
    if (!params.success) {
      await release(messageId);
      return { ok: false, message: "Paramètres de mission invalides." };
    }
    try {
      await callApi<{ job: Job }>("/missions/hunt", { method: "POST", body: params.data, admin: admin.email });
    } catch (callError) {
      await release(messageId); // la proposition reste disponible (budget, mission déjà en cours…)
      return { ok: false, message: callError instanceof ApiError ? callError.message : "Lancement impossible." };
    }
    refresh();
    return { ok: true, message: `Mission lancée : ${params.data.niche} à ${params.data.city}. Suivi dans Missions.` };
  }

  await release(messageId);
  return { ok: false, message: "Type de proposition non pris en charge." };
}

export async function dismissProposal(messageId: string): Promise<ActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(messageId).success) return { ok: false, message: "Requête invalide." };
  const { data, error } = await claim(messageId, "DISMISSED");
  if (error) return { ok: false, message: "Échec, réessayez." };
  if (!data) return { ok: false, message: "Proposition introuvable ou déjà traitée." };
  refresh();
  return { ok: true, message: "Proposition ignorée." };
}
