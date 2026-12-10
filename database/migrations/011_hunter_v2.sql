-- =============================================================================
-- Migration 011 — Hunter v2 : score de vendabilité et état du SIRET.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
-- Aucune fonction publique ni aucun droit modifié.
--
-- sellability_score : 0-100 (NULL = commerce trouvé avant le Hunter v2). Copywriter auto seulement si >= 70.
-- siret_status      : VERIFIED (code postal + rue ou activité + nom) | TO_VERIFY (rapprochement GPS seul).
--                     Aucun SMS tant que le SIRET n'est pas VERIFIED. Les commerces existants ont passé
--                     l'ancien contrôle strict : VERIFIED par défaut.
-- =============================================================================

BEGIN;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS sellability_score SMALLINT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_sellability_range;
ALTER TABLE businesses ADD CONSTRAINT businesses_sellability_range
    CHECK (sellability_score IS NULL OR sellability_score BETWEEN 0 AND 100);

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS siret_status TEXT NOT NULL DEFAULT 'VERIFIED';
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_siret_status_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_siret_status_check
    CHECK (siret_status IN ('VERIFIED', 'TO_VERIFY'));

COMMIT;
