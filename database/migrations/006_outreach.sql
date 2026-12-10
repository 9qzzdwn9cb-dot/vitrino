-- =============================================================================
-- Migration 006 — Agent Outreach (rédaction des messages de prospection)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Les brouillons sont des agent_tasks (agent OUTREACH, action SEND_MESSAGE) :
-- PENDING_APPROVAL -> APPROVED (relu par l'admin) -> EXECUTED (envoyé depuis son téléphone)
-- ou REJECTED. Les messages envoyés sont journalisés dans `messages` (OUTBOUND).
-- =============================================================================

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH'));

-- File d'approbation : recherche rapide des brouillons par commerce et par statut.
CREATE INDEX IF NOT EXISTS agent_tasks_business_action_idx
    ON agent_tasks (business_id, action_type, status);
