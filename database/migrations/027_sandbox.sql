-- =============================================================================
-- Migration 027 — Bac à sable des consignes d'agent (étape 75)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Nouveau type de mission SANDBOX : seuls l'agent testé, le commerce et le coût sont conservés,
-- jamais la consigne d'essai ni la demande. Aucune policy, aucun GRANT.
-- =============================================================================

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE', 'CALL_SUMMARY', 'SANDBOX'));
