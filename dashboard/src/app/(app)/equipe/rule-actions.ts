"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { appendRule, MAX_RULE_LENGTH } from "@/lib/agent-rules";
import { MAX_INSTRUCTIONS_LENGTH } from "@/lib/agents";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

const inputSchema = z.object({
  agentName: z.enum(["OUTREACH", "COPYWRITER"]),
  rule: z.string().max(MAX_RULE_LENGTH * 4), // marge pour les espaces retirés par normalizeRule ; le vrai plafond est dans appendRule
});

/**
 * Ajoute une règle d'une phrase à la fin des consignes durables d'un agent.
 * Le versionnage est assuré par le trigger agents_record_instructions_version (même chemin que applyProposal).
 */
export async function addAgentRule(agentName: string, rule: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = inputSchema.safeParse({ agentName, rule });
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const db = adminDb();
  const { data: agent, error } = await db
    .from("agents")
    .select("instructions, display_name")
    .eq("name", input.data.agentName)
    .maybeSingle();
  if (error || !agent) return { ok: false, message: "Agent introuvable, réessayez." };

  const result = appendRule(agent.instructions, input.data.rule, MAX_INSTRUCTIONS_LENGTH);
  if (!result.ok) return { ok: false, message: result.reason };

  // Concurrence optimiste : la mise à jour n'a lieu que si les consignes n'ont pas changé entre-temps.
  // PostgREST : « = NULL » ne correspond jamais, d'où .is() quand les consignes sont vides.
  const base = db
    .from("agents")
    .update({
      instructions: result.instructions,
      instructions_updated_by: `${admin.email} (règle depuis une correction)`,
    })
    .eq("name", input.data.agentName);
  const guarded = agent.instructions === null ? base.is("instructions", null) : base.eq("instructions", agent.instructions);
  const { data: updated, error: updateError } = await guarded.select("name").maybeSingle();
  if (updateError) {
    console.error("[dashboard] addAgentRule :", updateError);
    return { ok: false, message: "Impossible d'enregistrer la règle." };
  }
  if (!updated) return { ok: false, message: "Consignes modifiées entre-temps, réessayez." };

  const line = result.instructions.split("\n").pop()?.replace(/^- /, "") ?? "";
  const { error: messageError } = await db.from("agent_messages").insert({
    thread_key: `AGENT:${input.data.agentName}`,
    sender: "ADMIN",
    author_email: admin.email,
    content: `Règle ajoutée depuis une correction : ${line}`,
  });
  if (messageError) console.error("[dashboard] addAgentRule (message) :", messageError);

  revalidatePath("/equipe", "layout");
  revalidatePath("/messages");
  revalidatePath("/commerces/[id]", "page");
  return { ok: true, message: `Règle ajoutée aux consignes de ${agent.display_name}.` };
}
