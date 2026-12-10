-- =============================================================================
-- Migration 026 — Résumé IA de l'appel (étape 74)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Nouveau type de mission CALL_SUMMARY (agent CONCIERGE) : seul le coût et le slug sont
-- conservés, jamais les notes d'appel. Aucune policy, aucun GRANT.
-- =============================================================================

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE', 'CALL_SUMMARY'));
