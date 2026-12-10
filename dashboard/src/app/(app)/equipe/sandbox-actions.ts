"use server";

import { z } from "zod";

import { ApiError, callApi } from "@/lib/api";
import { MAX_INSTRUCTIONS_LENGTH } from "@/lib/agents";
import { requireAdmin } from "@/lib/auth";
import {
  isSandboxAgent,
  normalizeInstructions,
  REQUEST_MAX,
  REQUEST_MIN,
  requestRequired,
  sandboxErrorMessage,
  sandboxResponseSchema,
  SLUG_RE,
  type SandboxResponse,
} from "@/lib/sandbox";
import { adminDb } from "@/lib/supabase/admin";

export type SandboxResult = { ok: true; data: SandboxResponse } | { ok: false; message: string };

const inputSchema = z.object({
  slug: z.string().regex(SLUG_RE).max(63),
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH, "Consigne d'essai trop longue"),
  request: z.string().nullable().optional(),
});

/** Essai comparatif d'une consigne (aucune écriture : le backend ne touche ni la base ni les clients). */
export async function runSandbox(agentName: string, input: unknown): Promise<SandboxResult> {
  const admin = await requireAdmin();
  if (!isSandboxAgent(agentName)) return { ok: false, message: "Agent non pris en charge par le bac à sable." };
  const parsed = inputSchema.safeParse(
    typeof input === "object" && input !== null
      ? { ...input, instructions: typeof (input as { instructions?: unknown }).instructions === "string" ? normalizeInstructions((input as { instructions: string }).instructions) : undefined }
      : undefined,
  );
  if (!parsed.success) return { ok: false, message: "Requête invalide." };

  let request: string | null = null;
  if (requestRequired(agentName)) {
    request = (parsed.data.request ?? "").replace(/\r\n/g, "\n").trim();
    if (request.length < REQUEST_MIN || request.length > REQUEST_MAX) {
      return { ok: false, message: `La demande type doit faire entre ${REQUEST_MIN} et ${REQUEST_MAX} caractères.` };
    }
  }

  const { data: business, error } = await adminDb().from("businesses").select("slug").eq("slug", parsed.data.slug).maybeSingle();
  if (error) {
    console.error("[dashboard] bac à sable :", error);
    return { ok: false, message: "Lecture du commerce impossible." };
  }
  if (!business) return { ok: false, message: "Commerce introuvable." };

  try {
    const raw = await callApi<unknown>(`/agents/${agentName}/sandbox`, {
      method: "POST",
      body: { slug: parsed.data.slug, instructions: parsed.data.instructions, request },
      admin: admin.email,
      timeoutMs: 250_000,
    });
    const checked = sandboxResponseSchema.safeParse(raw);
    if (!checked.success || checked.data.agent !== agentName) {
      return { ok: false, message: "Réponse inattendue du backend." };
    }
    return { ok: true, data: checked.data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, message: sandboxErrorMessage(e.status, e.message) };
    console.error("[dashboard] bac à sable :", e);
    return { ok: false, message: "Erreur inattendue, voir les logs." };
  }
}
