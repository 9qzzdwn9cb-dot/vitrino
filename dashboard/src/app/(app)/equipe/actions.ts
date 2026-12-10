"use server";

/**
 * Actions de la vue « Équipe d'agents ». Chaque action : requireAdmin(), validation zod,
 * écriture via la clé secrète, revalidatePath. Elles renvoient toujours un ActionResult
 * (jamais d'exception vers le client).
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { MAX_INSTRUCTIONS_LENGTH } from "@/lib/agents";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

const uuid = z.uuid();
const groupName = z.string().trim().min(2, "Nom trop court").max(40, "Nom trop long");
const groupDescription = z.string().trim().max(200, "Description trop longue").optional();

function refresh(): void {
  revalidatePath("/equipe", "layout");
}

function dbFailure(context: string, error: { message: string; code?: string }): ActionResult {
  console.error(`[dashboard] ${context} :`, error);
  if (error.code === "23505") return { ok: false, message: "Ce nom de groupe existe déjà." };
  return { ok: false, message: "Échec de l'enregistrement, réessayez." };
}

/** Remplace les consignes d'un agent (la base enregistre automatiquement une nouvelle version). */
export async function updateInstructions(agentId: string, instructions: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  // Une Server Action peut être appelée avec n'importe quelles valeurs : vérifier le type avant tout traitement.
  if (typeof instructions !== "string") return { ok: false, message: "Requête invalide." };
  const parsed = z
    .object({ agentId: uuid, instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH, "Consignes trop longues") })
    .safeParse({ agentId, instructions: instructions.replace(/\r\n/g, "\n").trim() });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };

  const { data, error } = await adminDb()
    .from("agents")
    .update({ instructions: parsed.data.instructions, instructions_updated_by: admin.email })
    .eq("id", parsed.data.agentId)
    .select("id");
  if (error) return dbFailure("updateInstructions", error);
  if (!data.length) return { ok: false, message: "Agent introuvable." };
  refresh();
  return { ok: true, message: "Consignes enregistrées." };
}

/** Restaure une version précédente (enregistrée comme une nouvelle version, l'historique est conservé). */
export async function restoreVersion(agentId: string, versionId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!uuid.safeParse(agentId).success || !uuid.safeParse(versionId).success) {
    return { ok: false, message: "Requête invalide." };
  }
  const db = adminDb();
  const { data: version, error } = await db
    .from("agent_instruction_versions")
    .select("instructions")
    .eq("id", versionId)
    .eq("agent_id", agentId) // la version doit appartenir à CET agent
    .maybeSingle();
  if (error) return dbFailure("restoreVersion", error);
  if (!version) return { ok: false, message: "Version introuvable pour cet agent." };

  const { error: updateError } = await db
    .from("agents")
    .update({ instructions: version.instructions, instructions_updated_by: `${admin.email} (restauration)` })
    .eq("id", agentId);
  if (updateError) return dbFailure("restoreVersion", updateError);
  refresh();
  return { ok: true, message: "Version restaurée." };
}

/** Active ou désactive un agent : désactivé, il refuse toute mission (vérifié côté backend). */
export async function setAgentEnabled(agentId: string, enabled: boolean): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(agentId).success || typeof enabled !== "boolean") {
    return { ok: false, message: "Requête invalide." };
  }
  const { data, error } = await adminDb().from("agents").update({ enabled }).eq("id", agentId).select("display_name");
  if (error) return dbFailure("setAgentEnabled", error);
  if (!data.length) return { ok: false, message: "Agent introuvable." };
  refresh();
  return { ok: true, message: `${data[0].display_name} ${enabled ? "activé" : "désactivé"}.` };
}

export async function createGroup(name: string, description?: string): Promise<ActionResult> {
  await requireAdmin();
  const parsed = z.object({ name: groupName, description: groupDescription }).safeParse({ name, description });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };
  const { error } = await adminDb()
    .from("agent_groups")
    .insert({ name: parsed.data.name, description: parsed.data.description || null });
  if (error) return dbFailure("createGroup", error);
  refresh();
  return { ok: true, message: `Groupe « ${parsed.data.name} » créé.` };
}

export async function updateGroup(groupId: string, name: string, description?: string): Promise<ActionResult> {
  await requireAdmin();
  const parsed = z
    .object({ groupId: uuid, name: groupName, description: groupDescription })
    .safeParse({ groupId, name, description });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };
  const { data, error } = await adminDb()
    .from("agent_groups")
    .update({ name: parsed.data.name, description: parsed.data.description || null })
    .eq("id", parsed.data.groupId)
    .select("id");
  if (error) return dbFailure("updateGroup", error);
  if (!data.length) return { ok: false, message: "Groupe introuvable." };
  refresh();
  return { ok: true, message: "Groupe mis à jour." };
}

/** Supprime un groupe (les agents ne sont pas supprimés, seulement retirés du groupe). */
export async function deleteGroup(groupId: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(groupId).success) return { ok: false, message: "Requête invalide." };
  const { data, error } = await adminDb().from("agent_groups").delete().eq("id", groupId).select("name");
  if (error) return dbFailure("deleteGroup", error);
  if (!data.length) return { ok: false, message: "Groupe introuvable." };
  refresh();
  return { ok: true, message: `Groupe « ${data[0].name} » supprimé.` };
}

/** Définit la liste exacte des membres d'un groupe (ajouts et retraits calculés). */
export async function setGroupMembers(groupId: string, agentIds: string[]): Promise<ActionResult> {
  await requireAdmin();
  if (!Array.isArray(agentIds)) return { ok: false, message: "Requête invalide." };
  const parsed = z
    .object({ groupId: uuid, agentIds: z.array(uuid).max(50) })
    .safeParse({ groupId, agentIds: [...new Set(agentIds)] });
  if (!parsed.success) return { ok: false, message: "Requête invalide." };

  const db = adminDb();
  const { data: current, error } = await db
    .from("agent_group_members")
    .select("agent_id")
    .eq("group_id", parsed.data.groupId);
  if (error) return dbFailure("setGroupMembers", error);

  const wanted = new Set(parsed.data.agentIds);
  const existing = new Set(current.map((m) => m.agent_id as string));
  const toAdd = [...wanted].filter((id) => !existing.has(id));
  const toRemove = [...existing].filter((id) => !wanted.has(id));

  if (toAdd.length) {
    const { error: addError } = await db
      .from("agent_group_members")
      .insert(toAdd.map((agentId) => ({ group_id: parsed.data.groupId, agent_id: agentId })));
    if (addError) return dbFailure("setGroupMembers", addError);
  }
  if (toRemove.length) {
    const { error: removeError } = await db
      .from("agent_group_members")
      .delete()
      .eq("group_id", parsed.data.groupId)
      .in("agent_id", toRemove);
    if (removeError) return dbFailure("setGroupMembers", removeError);
  }
  refresh();
  return { ok: true, message: "Membres mis à jour." };
}
