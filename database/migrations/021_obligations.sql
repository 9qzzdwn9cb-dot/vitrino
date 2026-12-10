-- =============================================================================
-- Migration 021 — Calendrier des obligations du fondateur (URSSAF, TVA, CFE, domaine, clés, relecture juridique).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- obligation_settings : UNE seule ligne (id = TRUE), réglages saisis au QG.
-- obligation_events   : une ligne par obligation marquée « faite » pour une période donnée
--                       (ex. urssaf / 2027-Q1, avec le chiffre d'affaires déclaré en centimes).
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lues et écrites par le backend seul.
-- Les échéances elles-mêmes ne sont pas stockées : elles sont calculées par le code (backend/core/obligations.py).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS obligation_settings (
    id                   BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    company_created_on   DATE,
    urssaf_periodicity   TEXT NOT NULL DEFAULT 'QUARTERLY',
    domain_renewal_on    DATE,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE obligation_settings DROP CONSTRAINT IF EXISTS obligation_settings_check;
ALTER TABLE obligation_settings ADD CONSTRAINT obligation_settings_check CHECK (
        urssaf_periodicity IN ('MONTHLY', 'QUARTERLY')
    AND (company_created_on IS NULL OR company_created_on BETWEEN DATE '2020-01-01' AND DATE '2100-01-01')
    AND (domain_renewal_on IS NULL OR domain_renewal_on BETWEEN DATE '2020-01-01' AND DATE '2100-01-01')
);
INSERT INTO obligation_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS obligation_events (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind          TEXT NOT NULL,
    period        TEXT NOT NULL,
    done_on       DATE NOT NULL,
    amount_cents  BIGINT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (kind, period)
);
ALTER TABLE obligation_events DROP CONSTRAINT IF EXISTS obligation_events_check;
ALTER TABLE obligation_events ADD CONSTRAINT obligation_events_check CHECK (
        kind ~ '^[a-z_]{1,40}$'
    AND char_length(period) BETWEEN 1 AND 20
    AND period ~ '^[0-9A-Za-z-]+$'
    AND (amount_cents IS NULL OR amount_cents BETWEEN 0 AND 100000000)
);

ALTER TABLE obligation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE obligation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON obligation_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON obligation_events FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
