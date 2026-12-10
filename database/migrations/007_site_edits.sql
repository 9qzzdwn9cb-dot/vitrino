-- =============================================================================
-- Migration 007 — Modification d'un site déjà généré + historique des versions
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Les demandes de modification sont des agent_tasks (agent CONCIERGE, action EDIT_SITE) :
-- PENDING_APPROVAL -> EXECUTED (appliquée par l'admin) ou REJECTED.
-- Chaque site_config écrit (génération, modification, retour arrière) est archivé.
-- =============================================================================

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE'));

CREATE TABLE IF NOT EXISTS site_config_versions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    site_config  JSONB NOT NULL,
    source       TEXT NOT NULL,                      -- COPYWRITER | EDIT | RESTORE
    note         TEXT,                               -- ex. la demande d'origine
    created_by   TEXT,                               -- email de l'admin, ou agent
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT site_config_versions_source_check CHECK (source IN ('COPYWRITER', 'EDIT', 'RESTORE')),
    CONSTRAINT site_config_versions_note_length CHECK (note IS NULL OR char_length(note) <= 2000)
);

CREATE INDEX IF NOT EXISTS site_config_versions_business_idx
    ON site_config_versions (business_id, created_at DESC);

ALTER TABLE site_config_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON site_config_versions FROM anon, authenticated;

-- Version de départ pour les sites déjà générés (une seule fois).
INSERT INTO site_config_versions (business_id, site_config, source, note, created_by)
SELECT b.id, b.site_config, 'COPYWRITER', 'Version existante avant l''historique', 'migration 007'
FROM businesses b
WHERE b.site_config IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM site_config_versions v WHERE v.business_id = b.id);
