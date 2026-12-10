"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { certificateNote, parseCertificate, type CertificateState } from "@/lib/certificate";
import { normalizeDomain } from "@/lib/domain";
import { reservedDomains } from "@/lib/env";
import { revalidateSite } from "@/lib/revalidate-site";
import { adminDb } from "@/lib/supabase/admin";

const CACHE_WARNING = " Attention : le cache du site n'a pas été rafraîchi (REVALIDATE_SECRET absent ou site injoignable), l'ancienne version peut rester visible quelques heures.";
const DOMAIN_STATUSES = ["TRIAL", "ACTIVE", "PAST_DUE"];
const idSchema = z.uuid();
const domainSchema = z.string().min(1).max(300);

async function current(businessId: string) {
  const { data } = await adminDb().from("businesses").select("id, slug, status, custom_domain, custom_domain_confirmed_at").eq("id", businessId).maybeSingle();
  return data as { id: string; slug: string; status: string; custom_domain: string | null; custom_domain_confirmed_at: string | null } | null;
}

/** Retire l'ancien domaine de Cloudflare (au mieux : le ménage quotidien du backend rattrape un échec). */
async function dropCertificate(oldDomain: string | null, admin: string, keep: string | null = null): Promise<void> {
  if (!oldDomain) return;
  const hostname = oldDomain.startsWith("www.") ? oldDomain : `www.${oldDomain}`;
  if (hostname === keep) return; // « martin.fr » devenu « www.martin.fr » : même certificat
  try {
    await callApi(`/domains/certificate?hostname=${encodeURIComponent(hostname)}`, { method: "DELETE", admin, timeoutMs: 10_000 });
  } catch (error) {
    console.error("[dashboard] retrait du certificat :", error instanceof ApiError ? error.message : error);
  }
}

/** Demande le certificat du domaine enregistré ; « unavailable » si le backend ou Cloudflare ne répond pas. */
async function ensureCertificate(slug: string, admin: string): Promise<CertificateState | "unavailable"> {
  try {
    const res = await callApi<unknown>(`/businesses/${encodeURIComponent(slug)}/domain/certificate`, { method: "POST", admin, timeoutMs: 15_000 });
    return parseCertificate(res)?.state ?? "unavailable";
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) return "disabled";
    console.error("[dashboard] demande du certificat :", error instanceof ApiError ? error.message : error);
    return "unavailable";
  }
}

function refresh(id: string) {
  revalidatePath(`/commerces/${id}`);
  revalidatePath("/commerces");
}

/** Enregistre le domaine du client sous sa forme canonique `www.<domaine>`. */
export async function setCustomDomain(businessId: string, rawDomain: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = z.object({ businessId: idSchema, rawDomain: domainSchema }).safeParse({ businessId, rawDomain });
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const normalized = normalizeDomain(input.data.rawDomain, reservedDomains());
  if (!normalized.ok) return { ok: false, message: normalized.message };

  const business = await current(input.data.businessId);
  if (!business) return { ok: false, message: "Commerce introuvable." };
  if (!DOMAIN_STATUSES.includes(business.status)) {
    return { ok: false, message: "Le domaine se branche seulement pour un essai ou un client." };
  }

  // Unicité aussi sur la forme sans www (anciennes lignes enregistrées autrement).
  const { data: taken } = await adminDb()
    .from("businesses")
    .select("id")
    .in("custom_domain", [normalized.apex, normalized.canonical])
    .neq("id", business.id)
    .limit(1);
  if (taken?.length) return { ok: false, message: "Ce domaine est déjà utilisé par un autre commerce." };

  const { error } = await adminDb().from("businesses").update({ custom_domain: normalized.canonical }).eq("id", business.id);
  if (error) {
    if (error.code === "23505") return { ok: false, message: "Ce domaine est déjà utilisé par un autre commerce." };
    console.error("[dashboard] setCustomDomain :", error);
    return { ok: false, message: "Échec de l'enregistrement du domaine." };
  }

  let cached = true;
  if (business.custom_domain && business.custom_domain !== normalized.canonical) {
    cached = (await revalidateSite(business.slug, business.custom_domain)) && cached;
  }
  cached = (await revalidateSite(business.slug, normalized.canonical)) && cached;
  if (business.custom_domain && business.custom_domain !== normalized.canonical) {
    await dropCertificate(business.custom_domain, admin.email, normalized.canonical);
  }
  const certificate = certificateNote(await ensureCertificate(business.slug, admin.email));
  refresh(business.id);
  return {
    ok: true,
    message: `Domaine enregistré : ${normalized.canonical}.${business.custom_domain_confirmed_at ? " Redirection à reconfirmer." : ""}${certificate}${cached ? "" : CACHE_WARNING}`,
  };
}

export async function removeCustomDomain(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };

  const { error } = await adminDb().from("businesses").update({ custom_domain: null }).eq("id", business.id);
  if (error) {
    console.error("[dashboard] removeCustomDomain :", error);
    return { ok: false, message: "Échec du retrait du domaine." };
  }
  const cached = await revalidateSite(business.slug, business.custom_domain);
  await dropCertificate(business.custom_domain, admin.email);
  refresh(business.id);
  return { ok: true, message: `Domaine retiré.${cached ? "" : CACHE_WARNING}` };
}

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    // 429 : detail = { message, retryAfterSeconds } (anti-abus du backend, 1 vérification / 30 s).
    const parsed = z.object({ message: z.string(), retryAfterSeconds: z.number().int() }).safeParse(error.detail);
    if (parsed.success) return `${parsed.data.message} Réessayez dans ${parsed.data.retryAfterSeconds} s.`;
    return error.message;
  }
  console.error("[dashboard] domaine :", error);
  return fallback;
}

/** Confirme le branchement (DNS + HTTPS vérifiés par le backend) : active la redirection 301 de la démo. */
export async function confirmCustomDomain(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };
  try {
    const res = await callApi<{ customDomain: string; revalidated: boolean }>(`/businesses/${encodeURIComponent(business.slug)}/domain/confirm`, {
      method: "POST",
      admin: admin.email,
      timeoutMs: 30_000,
    });
    refresh(business.id);
    return { ok: true, message: `Redirection activée vers ${res.customDomain}.${res.revalidated ? "" : CACHE_WARNING}` };
  } catch (error) {
    return { ok: false, message: apiMessage(error, "Échec de la confirmation du domaine.") };
  }
}

/** Désactive la redirection de la démo vers le domaine du client. */
export async function unconfirmCustomDomain(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };
  try {
    const res = await callApi<{ revalidated: boolean }>(`/businesses/${encodeURIComponent(business.slug)}/domain/confirm`, {
      method: "DELETE",
      admin: admin.email,
      timeoutMs: 30_000,
    });
    refresh(business.id);
    return { ok: true, message: `Redirection désactivée.${res.revalidated ? "" : CACHE_WARNING}` };
  } catch (error) {
    return { ok: false, message: apiMessage(error, "Échec de la désactivation de la redirection.") };
  }
}

/** Demande (ou revérifie) le certificat HTTPS du domaine du client chez Cloudflare. */
export async function refreshCertificate(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };
  try {
    const res = parseCertificate(
      await callApi<unknown>(`/businesses/${encodeURIComponent(business.slug)}/domain/certificate`, { method: "POST", admin: admin.email, timeoutMs: 30_000 }),
    );
    refresh(business.id);
    if (!res) return { ok: false, message: "Réponse du serveur illisible." };
    return { ok: true, message: certificateNote(res.state).trim() };
  } catch (error) {
    return { ok: false, message: apiMessage(error, "Échec de la demande du certificat.") };
  }
}
