-- =============================================================================
-- Migration 029 — Lien de gestion du commerçant (/gerer), sans mot de passe.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- merchant_links : un lien créé par le fondateur depuis le QG pour un commerce (essai, client, impayé).
--   token_hash   : empreinte SHA-256 (hex) du jeton ; le jeton lui-même n'est JAMAIS stocké.
--   expires_at   : 90 jours après la création ; revoked_at : révocation (ou remplacement par un nouveau lien).
--   last_used_at : dernière ouverture ou action du commerçant.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lue et écrite par le backend (clé secrète).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS merchant_links (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id   UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ NOT NULL,
    revoked_at    TIMESTAMPTZ,
    last_used_at  TIMESTAMPTZ,
    created_by    TEXT,
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS merchant_links_business_idx ON merchant_links (business_id, created_at DESC);

ALTER TABLE merchant_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON merchant_links FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
