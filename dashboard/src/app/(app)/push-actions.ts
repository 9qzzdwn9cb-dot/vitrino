"use server";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { endpointSchema, subscriptionSchema, type PushSubscriptionInput } from "@/lib/push-client";

/** Message utilisateur pour une erreur du backend : jamais de secret ni de clé. */
function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    if (error.status === 503) return { ok: false, message: "Les notifications ne sont pas configurées sur le serveur." };
    if (error.status === 422) return { ok: false, message: "Abonnement refusé : appareil ou service de notification non reconnu." };
    if (error.status === 502) return { ok: false, message: error.message };
  }
  console.error("[dashboard] push :", error instanceof ApiError ? `HTTP ${error.status}` : "erreur inattendue");
  return { ok: false, message: fallback };
}

/** Clé publique VAPID (null = non configuré ou backend injoignable). */
export async function getPushPublicKey(): Promise<{ ok: true; publicKey: string | null } | { ok: false; message: string }> {
  await requireAdmin();
  try {
    const { publicKey } = await callApi<{ publicKey: string | null }>("/push/public-key");
    return { ok: true, publicKey: typeof publicKey === "string" && publicKey ? publicKey : null };
  } catch (error) {
    const r = failure(error, "Impossible de lire la configuration des notifications.");
    return { ok: false, message: r.message };
  }
}

export async function savePushSubscription(sub: PushSubscriptionInput): Promise<ActionResult> {
  await requireAdmin();
  const parsed = subscriptionSchema.safeParse(sub);
  if (!parsed.success) return { ok: false, message: "Abonnement invalide." };
  try {
    await callApi("/push/subscriptions", { method: "POST", body: parsed.data });
    return { ok: true, message: "Notifications activées sur cet appareil." };
  } catch (error) {
    return failure(error, "Échec de l'enregistrement de l'abonnement.");
  }
}

export async function deletePushSubscription(endpoint: string): Promise<ActionResult> {
  await requireAdmin();
  const parsed = endpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: false, message: "Abonnement invalide." };
  try {
    await callApi("/push/subscriptions", { method: "DELETE", body: { endpoint: parsed.data } });
    return { ok: true, message: "Notifications désactivées sur cet appareil." };
  } catch (error) {
    return failure(error, "Échec de la suppression de l'abonnement.");
  }
}

export async function sendTestPush(): Promise<ActionResult> {
  await requireAdmin();
  try {
    const { sent } = await callApi<{ sent: number; removed: number }>("/push/test", { method: "POST" });
    return sent > 0
      ? { ok: true, message: `Notification envoyée à ${sent} appareil${sent > 1 ? "s" : ""}.` }
      : { ok: false, message: "Aucun appareil abonné : activez d'abord les notifications." };
  } catch (error) {
    return failure(error, "Échec de l'envoi du test.");
  }
}
