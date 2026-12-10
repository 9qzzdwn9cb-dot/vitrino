/**
 * Lien de connexion collé dans l'app installée (iOS : cookies séparés de Safari, et le modèle d'e-mail
 * Supabase n'est pas modifiable sans SMTP personnalisé). Module pur, testable avec `node --test`.
 *
 * Forme du lien envoyé par Supabase Auth (internal/mailer, getPath) :
 *   https://<projet>.supabase.co/auth/v1/verify?token=<TokenHash>&type=magiclink&redirect_to=…
 * `token` est le jeton HACHÉ, celui qu'attend `verifyOtp({ token_hash, type })`.
 */

export type ParsedMagicLink = { tokenHash: string; type: "magiclink" | "email" };

const TOKEN_HASH = /^[A-Za-z0-9_-]{16,200}$/;

/** Renvoie le jeton si le lien vient bien du projet Supabase `supabaseUrl`, sinon null. */
export function parseMagicLink(raw: string, supabaseUrl: string): ParsedMagicLink | null {
  let link: URL;
  let project: URL;
  try {
    link = new URL(raw.trim());
    project = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (link.protocol !== "https:" || link.host !== project.host) return null;
  if (link.pathname.replace(/\/+$/, "") !== "/auth/v1/verify") return null;
  const type = link.searchParams.get("type");
  const tokenHash = link.searchParams.get("token");
  if ((type !== "magiclink" && type !== "email") || !tokenHash || !TOKEN_HASH.test(tokenHash)) return null;
  return { tokenHash, type };
}
