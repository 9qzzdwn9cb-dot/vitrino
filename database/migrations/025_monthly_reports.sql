-- =============================================================================
-- Migration 025 — Bilan mensuel des clics : suivi des envois (un bilan par client et par mois).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- monthly_reports : une ligne quand le fondateur marque « envoyé » le bilan d'un mois de Paris.
--   month   : mois du bilan (YYYY-MM, heure de Paris), c.-à-d. le mois résumé, pas le mois d'envoi.
--   sent_at : moment où le fondateur l'a marqué envoyé (l'envoi lui-même est manuel : WhatsApp ou SMS).
--   Aucun texte ni donnée personnelle stockés : le bilan se recalcule à partir des statistiques anonymes.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lue et écrite par le QG (clé secrète, serveur).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS monthly_reports (
    business_id  UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    month        TEXT NOT NULL,
    sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_id, month)
);
ALTER TABLE monthly_reports DROP CONSTRAINT IF EXISTS monthly_reports_month_check;
ALTER TABLE monthly_reports ADD CONSTRAINT monthly_reports_month_check
    CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

ALTER TABLE monthly_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON monthly_reports FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
