import { healthPayload } from "@/lib/health";

/**
 * Vérification de vie du serveur (déploiement, supervision) : répond 200 sans toucher à la base.
 *   GET /api/sante -> { "ok": true, "config": "complete" | "incomplete" }
 * Avec `Authorization: Bearer <REVALIDATE_SECRET>`, ajoute `issues` (liste des réglages à compléter).
 */
export function GET(request: Request) {
  return Response.json(healthPayload(process.env, request.headers.get("authorization")), {
    headers: { "Cache-Control": "no-store" },
  });
}
