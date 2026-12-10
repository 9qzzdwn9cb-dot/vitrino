-- =============================================================================
-- Migration 018 — Abonnements Web Push (notifications vers l'iPhone du fondateur).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- Table push_subscriptions : une ligne par appareil abonné. RLS activée, AUCUNE policy,
-- aucun droit pour anon / authenticated : lue et écrite uniquement par le backend (clé secrète).
-- p256dh et auth sont des secrets de chiffrement propres à l'abonnement : ne jamais les exposer.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    label           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_success_at TIMESTAMPTZ
);

ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_check;
ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_check CHECK (
        char_length(endpoint) <= 1000
    AND endpoint ~ '^https://'
    AND char_length(p256dh) BETWEEN 1 AND 200
    AND char_length(auth) BETWEEN 1 AND 100
    AND (label IS NULL OR char_length(label) BETWEEN 1 AND 80)
);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_subscriptions FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
