-- =============================================================================
-- Migration 030 — Autopilote : pipeline planifié (une chasse + des brouillons SMS par jour ouvré).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- autopilot_settings : UNE seule ligne (id = TRUE), réglée depuis le QG.
--   enabled        : interrupteur général (désactivé par défaut).
--   run_hour       : heure de Paris à partir de laquelle le lancement du jour est permis (6 à 17).
--   daily_cap_usd  : plafond d'estimation de l'Autopilote par jour, EN PLUS des budgets jour / mois existants.
--   outreach_limit : brouillons SMS demandés par jour (0 = aucun).
--   last_run_on    : jour de Paris du dernier lancement réservé (réservation atomique, une fois par jour).
-- autopilot_targets : cibles (métier + ville) tournant à tour de rôle ; le code plafonne à 10 cibles.
-- Le journal de l'Autopilote = lignes agent_jobs avec requested_by = 'autopilote' (colonne texte libre, aucune contrainte).
-- Tout s'arrête à la file d'approbation : aucun envoi, aucun changement de statut.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lues et écrites par le backend seul.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS autopilot_settings (
    id              BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    run_hour        SMALLINT NOT NULL DEFAULT 7 CHECK (run_hour BETWEEN 6 AND 17),
    daily_cap_usd   NUMERIC(6, 2) NOT NULL DEFAULT 0.50 CHECK (daily_cap_usd > 0 AND daily_cap_usd <= 5),
    outreach_limit  SMALLINT NOT NULL DEFAULT 5 CHECK (outreach_limit BETWEEN 0 AND 20),
    last_run_on     DATE,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO autopilot_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS autopilot_targets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    niche       TEXT NOT NULL CHECK (char_length(niche) BETWEEN 2 AND 40),
    city        TEXT NOT NULL CHECK (char_length(city) BETWEEN 2 AND 60),
    max_places  SMALLINT NOT NULL DEFAULT 10 CHECK (max_places BETWEEN 1 AND 20),
    generate    BOOLEAN NOT NULL DEFAULT TRUE,
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    last_run_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS autopilot_targets_unique_idx ON autopilot_targets (lower(niche), lower(city));

ALTER TABLE autopilot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE autopilot_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON autopilot_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON autopilot_targets FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
