-- =============================================================================
-- Migration 031 — Notification e-mail du commerçant à chaque demande de devis.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- businesses.quote_notify_email : adresse donnée par le commerçant au fondateur, saisie dans le QG
--   (jamais l'e-mail récupéré sur Google). NULL = aucun envoi. Jamais dans site_config (public).
-- quote_requests.notified_at      : envoi réussi au commerçant (NULL = pas encore, ou jamais).
-- quote_requests.notify_attempts  : tentatives d'envoi (le backend s'arrête à 5).
-- RLS inchangée : aucune policy, aucun droit pour anon / authenticated.
-- =============================================================================

BEGIN;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS quote_notify_email TEXT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_quote_notify_email_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_quote_notify_email_check CHECK (
    quote_notify_email IS NULL
    OR (char_length(quote_notify_email) <= 254 AND quote_notify_email ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$')
);

ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS notify_attempts SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_notify_attempts_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_notify_attempts_check CHECK (notify_attempts BETWEEN 0 AND 100);

-- File d'envoi : demandes pas encore notifiées.
CREATE INDEX IF NOT EXISTS quote_requests_to_notify_idx ON quote_requests (created_at) WHERE notified_at IS NULL;

COMMIT;
