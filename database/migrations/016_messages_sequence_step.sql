-- =============================================================================
-- Migration 016 — étape de la séquence d'essai sur les messages envoyés.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- « Marquer envoyé » (QG, fiche d'un commerce en essai) enregistre le message WhatsApp copié par le
-- fondateur dans `messages` avec l'étape de la séquence (J0, J1, J3, J5, J7). Une étape compte pour l'essai
-- en cours seulement (messages postérieurs au début d'essai) : pas d'unicité en base, pour qu'un commerce
-- qui refait un essai reparte de J0 ; le doublon est refusé par le QG.
-- AUCUN nouvel accès : ni policy ni GRANT (la table reste fermée à anon/authenticated).
-- =============================================================================

BEGIN;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS sequence_step TEXT;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_sequence_step_check;
ALTER TABLE messages ADD CONSTRAINT messages_sequence_step_check
    CHECK (sequence_step IS NULL OR (sequence_step IN ('J0', 'J1', 'J3', 'J5', 'J7') AND direction = 'OUTBOUND'));

DROP INDEX IF EXISTS messages_sequence_step_unique;  -- version précédente de cette migration
CREATE INDEX IF NOT EXISTS messages_sequence_step_idx
    ON messages (business_id, created_at) WHERE sequence_step IS NOT NULL;

COMMIT;
