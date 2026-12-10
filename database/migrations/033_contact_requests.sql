-- =============================================================================
-- Migration 033 — Formulaire de contact de la page d'accueil (domaine racine).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. Table contact_requests : messages laissés par des commerçants sur la page d'accueil.
--    RLS activée, aucune policy, aucun droit pour anon / authenticated.
-- 2. Fonction submit_contact_request : SEUL nouvel accès public (EXECUTE pour anon, comme
--    submit_quote_request) :
--    - contrôle longueur et format de chaque champ (exception si invalide) ;
--    - plafond global de 30 messages par jour (heure de Paris) contre le spam : au-delà, erreur
--      'contact quota' (le site affiche une page d'erreur, jamais un faux « message envoyé ») ;
--    - ne renvoie rien.
--    Aucune IP, aucun cookie, aucun identifiant de visiteur n'est stocké.
-- Conservation : 12 mois (scripts/purge_prospects.py).
-- =============================================================================

BEGIN;

-- 1. Table ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contact_requests (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    name           TEXT NOT NULL,
    business_name  TEXT,
    phone          TEXT,
    email          TEXT,
    message        TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'NEW',
    handled_at     TIMESTAMPTZ
);

ALTER TABLE contact_requests DROP CONSTRAINT IF EXISTS contact_requests_check;
ALTER TABLE contact_requests ADD CONSTRAINT contact_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (business_name IS NULL OR char_length(business_name) BETWEEN 1 AND 80)
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND char_length(message) BETWEEN 10 AND 1000
    AND concat(name, business_name) !~ '[[:cntrl:]]'
);

CREATE INDEX IF NOT EXISTS contact_requests_created_idx ON contact_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS contact_requests_new_idx ON contact_requests (created_at) WHERE status = 'NEW';

ALTER TABLE contact_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON contact_requests FROM anon, authenticated;


-- 2. Fonction publique --------------------------------------------------------------
CREATE OR REPLACE FUNCTION submit_contact_request(
    p_name     TEXT,
    p_business TEXT,
    p_phone    TEXT,
    p_email    TEXT,
    p_message  TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_today    DATE := (NOW() AT TIME ZONE 'Europe/Paris')::DATE;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_business TEXT := nullif(btrim(p_business), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_message  TEXT := nullif(btrim(p_message), '');
BEGIN
    -- Champs : mêmes règles que la contrainte de la table, sans caractères de contrôle.
    IF v_name IS NULL OR char_length(v_name) > 80
       OR (v_business IS NOT NULL AND char_length(v_business) > 80)
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254
           OR v_email !~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
       OR concat(v_name, v_business) ~ '[[:cntrl:]]'
       OR replace(replace(v_message, E'\n', ''), E'\r', '') ~ '[[:cntrl:]]'
    THEN
        RAISE EXCEPTION 'invalid contact request' USING ERRCODE = '22023';
    END IF;

    -- Plafond quotidien global (verrou pour que deux envois simultanés ne le dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('contact_requests', 0));
    IF (SELECT count(*) FROM public.contact_requests AS c
        WHERE c.created_at >= (v_today::TIMESTAMP AT TIME ZONE 'Europe/Paris')) >= 30 THEN
        RAISE EXCEPTION 'contact quota' USING ERRCODE = '53400';
    END IF;

    INSERT INTO public.contact_requests (name, business_name, phone, email, message)
    VALUES (v_name, v_business, v_phone, v_email, v_message);
END;
$$;

REVOKE ALL ON FUNCTION submit_contact_request(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_contact_request(TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, service_role;

COMMIT;
