-- =============================================================================
-- Migration 028 — Parrainage local à J+30 : suivi des demandes envoyées (une par client, pour toujours).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- referral_requests : une ligne quand le fondateur marque « envoyée » la demande de parrainage d'un client.
--   sent_at : moment du marquage (l'envoi lui-même est manuel : SMS ou WhatsApp).
--   Aucun texte ni donnée personnelle stockés : le message se recalcule.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lue et écrite par le QG (clé secrète, serveur).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS referral_requests (
    business_id  UUID PRIMARY KEY REFERENCES businesses (id) ON DELETE CASCADE,
    sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE referral_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON referral_requests FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
