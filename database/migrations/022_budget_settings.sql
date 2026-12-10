-- =============================================================================
-- Migration 022 — Budget mensuel des API (plafond, blocage, alertes 50 / 80 / 100 %).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- budget_settings : UNE seule ligne (id = TRUE), réglée depuis la page Finances du QG.
--   monthly_budget_usd  : budget par mois de Paris (USD, comme les coûts mesurés).
--   block_at_limit      : refuser une mission / discussion / modification qui ferait dépasser le budget du mois.
--   last_alert_month    : mois de Paris (YYYY-MM) du dernier seuil notifié ;
--   last_alert_percent  : dernier seuil notifié ce mois-là (50, 80 ou 100) : un seul envoi par seuil et par mois.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lue et écrite par le backend seul.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS budget_settings (
    id                  BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    monthly_budget_usd  NUMERIC(10, 2) NOT NULL DEFAULT 15,
    block_at_limit      BOOLEAN NOT NULL DEFAULT TRUE,
    last_alert_month    TEXT,
    last_alert_percent  INTEGER,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE budget_settings DROP CONSTRAINT IF EXISTS budget_settings_check;
ALTER TABLE budget_settings ADD CONSTRAINT budget_settings_check CHECK (
        monthly_budget_usd > 0 AND monthly_budget_usd <= 1000
    AND (last_alert_month IS NULL OR last_alert_month ~ '^[0-9]{4}-[0-9]{2}$')
    AND (last_alert_percent IS NULL OR last_alert_percent IN (50, 80, 100))
);
INSERT INTO budget_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE budget_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_settings FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
