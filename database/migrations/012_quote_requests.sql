-- =============================================================================
-- Migration 012 — Demandes de devis envoyées depuis le site d'un client.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. Table quote_requests : RLS activée, AUCUNE policy, aucun droit pour anon / authenticated.
--    Lue et mise à jour uniquement par le backend et le serveur du QG (clé secrète).
-- 2. Fonction submit_quote_request : SEUL nouvel accès public (EXECUTE pour anon, comme record_visit).
--    - n'écrit que pour un client dont le module est actif : TRIAL, ou ACTIVE / PAST_DUE en PREMIUM,
--      ET dont la mise en page contient la section quote_request ;
--    - contrôle longueur et format de chaque champ (exception si invalide) ;
--    - plafond de 20 demandes par jour (heure de Paris) et par commerce ;
--    - ne renvoie rien : impossible de s'en servir pour savoir si un commerce existe ou est client.
--    Aucune IP, aucun cookie, aucun identifiant de visiteur n'est stocké.
-- Conservation : 12 mois (scripts/purge_prospects.py), suppression avec le commerce (ON DELETE CASCADE).
-- =============================================================================

BEGIN;

-- 1. Table ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quote_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    name         TEXT NOT NULL,
    phone        TEXT,
    email        TEXT,
    service      TEXT,
    message      TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'NEW',
    handled_at   TIMESTAMPTZ
);

ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND (service IS NULL OR char_length(service) BETWEEN 1 AND 60)
    AND char_length(message) BETWEEN 10 AND 1000
);

CREATE INDEX IF NOT EXISTS quote_requests_business_idx ON quote_requests (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quote_requests_new_idx ON quote_requests (created_at) WHERE status = 'NEW';

ALTER TABLE quote_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON quote_requests FROM anon, authenticated;


-- 2. Fonction publique --------------------------------------------------------------
CREATE OR REPLACE FUNCTION submit_quote_request(
    p_slug    TEXT,
    p_domain  TEXT,
    p_name    TEXT,
    p_phone   TEXT,
    p_email   TEXT,
    p_service TEXT,
    p_message TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id       UUID;
    v_services JSONB;
    v_today    DATE := (NOW() AT TIME ZONE 'Europe/Paris')::DATE;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_service  TEXT := nullif(btrim(p_service), '');
    v_message  TEXT := nullif(btrim(p_message), '');
BEGIN
    -- Champs : mêmes règles que la contrainte de la table, sans caractères de contrôle.
    IF v_name IS NULL OR char_length(v_name) > 80
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254 OR v_email !~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'))
       OR (v_service IS NOT NULL AND char_length(v_service) > 60)
       OR concat(v_name, v_service) ~ '[[:cntrl:]]'
       OR replace(replace(v_message, E'\n', ''), E'\r', '') ~ '[[:cntrl:]]'
    THEN
        RAISE EXCEPTION 'invalid quote request' USING ERRCODE = '22023';
    END IF;

    -- Commerce client dont le module est actif (sinon : rien, sans erreur).
    SELECT b.id, b.site_config->'quoteRequest'->'services' INTO v_id, v_services
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND (b.status = 'TRIAL' OR (b.status IN ('ACTIVE', 'PAST_DUE') AND b.plan = 'PREMIUM'))
      AND b.site_config->'sections' @> '[{"type": "quote_request"}]'::jsonb
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;

    IF v_id IS NULL THEN
        RETURN;
    END IF;

    -- Prestation : seulement une valeur de la liste réglée par le commerçant.
    IF v_service IS NOT NULL
       AND NOT (jsonb_typeof(v_services) = 'array' AND v_services @> jsonb_build_array(v_service)) THEN
        v_service := NULL;
    END IF;

    -- Plafond quotidien par commerce (verrou pour que deux envois simultanés ne le dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('quote_requests:' || v_id::TEXT, 0));
    IF (SELECT count(*) FROM public.quote_requests AS q
        WHERE q.business_id = v_id
          AND q.created_at >= (v_today::TIMESTAMP AT TIME ZONE 'Europe/Paris')) >= 20 THEN
        RETURN;
    END IF;

    INSERT INTO public.quote_requests (business_id, name, phone, email, service, message)
    VALUES (v_id, v_name, v_phone, v_email, v_service, v_message);
END;
$$;

REVOKE ALL ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
