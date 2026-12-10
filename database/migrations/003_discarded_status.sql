-- =============================================================================
-- Migration 003 — Statut DISCARDED (prospect écarté depuis le dashboard)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Un commerce écarté reste en base pour que le Hunter ne le repropose pas ;
-- get_public_site ne le sert pas (statut absent de sa liste).
-- =============================================================================

ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_status_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_status_check
    CHECK (status IN ('SCRAPED', 'GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'CHURNED', 'DISCARDED'));
