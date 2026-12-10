"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { isAllowedEmail } from "@/lib/auth";
import { parseMagicLink } from "@/lib/magic-link";
import { env } from "@/lib/env";
import { createAuthClient } from "@/lib/supabase/server";

export type LoginState = { status: "idle" | "sent" | "error"; message?: string; email?: string };

const SENT_MESSAGE = "Si cette adresse est autorisée, un lien de connexion vient de lui être envoyé.";

export async function sendMagicLink(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = z.email().safeParse(String(formData.get("email") ?? "").trim().toLowerCase());
  if (!parsed.success) return { status: "error", message: "Adresse email invalide." };
  const email = parsed.data;

  // Même réponse que l'email soit autorisé ou non : on ne révèle pas la liste.
  if (!isAllowedEmail(parsed.data)) return { status: "sent", message: SENT_MESSAGE, email };

  const supabase = await createAuthClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    // Aucun compte n'est créé à la volée : seuls les comptes existants peuvent se connecter.
    options: { shouldCreateUser: false, emailRedirectTo: new URL("/auth/callback", env().DASHBOARD_URL).toString() },
  });
  if (error) {
    console.error("[dashboard] signInWithOtp :", error.message);
    if (error.status === 429) return { status: "error", message: "Trop de demandes, réessayez dans quelques minutes." };
  }
  return { status: "sent", message: SENT_MESSAGE, email };
}

const CODE_ERROR = "Code invalide ou expiré.";

/** Connexion par code à usage unique : indispensable en app installée (cookies séparés de Safari sur iOS). */
export async function verifyCode(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const parsedEmail = z.email().safeParse(email);
  const parsedCode = z.string().regex(/^\d{6,8}$/).safeParse(String(formData.get("code") ?? "").replace(/\s/g, ""));
  const retry: LoginState = { status: "sent", email };
  if (!parsedEmail.success || !parsedCode.success || !isAllowedEmail(parsedEmail.data)) {
    return { ...retry, message: CODE_ERROR };
  }

  const supabase = await createAuthClient();
  const { data, error } = await supabase.auth.verifyOtp({ email: parsedEmail.data, token: parsedCode.data, type: "email" });
  if (error || !data.user) {
    if (error?.status === 429) return { ...retry, message: "Trop de tentatives, réessayez dans quelques minutes." };
    return { ...retry, message: CODE_ERROR };
  }
  if (!data.user.email || !isAllowedEmail(data.user.email)) {
    await supabase.auth.signOut();
    return { ...retry, message: CODE_ERROR };
  }
  redirect("/");
}

const LINK_ERROR = "Lien invalide ou expiré : demandez-en un nouveau.";

/** Connexion par le lien de l'e-mail collé dans l'app installée (le lien n'est jamais ouvert dans Safari). */
export async function verifyLink(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const retry: LoginState = { status: "sent", email };
  const raw = String(formData.get("link") ?? "");
  const parsed = raw.length <= 2000 ? parseMagicLink(raw, env().SUPABASE_URL) : null;
  if (!parsed) return { ...retry, message: LINK_ERROR };

  const supabase = await createAuthClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: parsed.tokenHash, type: parsed.type });
  if (error || !data.user) {
    // Raison seulement (jamais le lien ni le jeton) : expiré, déjà utilisé, etc.
    console.error("[dashboard] verifyLink :", error?.status ?? "-", error?.code ?? "-", error?.message ?? "aucun utilisateur");
    if (error?.status === 429) return { ...retry, message: "Trop de tentatives, réessayez dans quelques minutes." };
    return { ...retry, message: LINK_ERROR };
  }
  // Le jeton désigne son propre compte : on revérifie la liste blanche (comptes créés hors QG).
  if (!data.user.email || !isAllowedEmail(data.user.email)) {
    await supabase.auth.signOut();
    return { ...retry, message: LINK_ERROR };
  }
  redirect("/");
}

export async function signOut(): Promise<void> {
  const supabase = await createAuthClient();
  await supabase.auth.signOut();
  redirect("/login");
}
