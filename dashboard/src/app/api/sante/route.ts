/**
 * Vérification de vie du QG (déploiement, supervision) : répond 200, sans session, sans base, sans aucune donnée.
 *   GET /api/sante -> { "ok": true }
 */
export function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
