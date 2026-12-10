-- =============================================================================
-- Migration 013 — Durcissement du formulaire de devis (suite à la relecture de l'étape 18).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
-- AUCUN nouvel accès : un accès est même RETIRÉ (rôle authenticated, inutile au site).
--
-- 1. Message : les retours à la ligne \r\n (envoyés par les navigateurs) comptent pour 1 caractère.
-- 2. Prestation invalide (trop longue, caractère de contrôle, hors liste) : ignorée au lieu de bloquer l'envoi.
-- 3. E-mail : caractères de contrôle refusés (fonction et contrainte de la table).
-- 4. Plafond : au-delà de 20 demandes par jour et par commerce, les suivantes ne sont plus perdues
--    en silence : elles sont rangées en SPAM (visibles dans le QG), jusqu'à 100 par jour au total.
--    Un tiers qui sature le plafond ne peut donc plus faire disparaître les vraies demandes.
-- 5. submit_quote_request : EXECUTE retiré au rôle authenticated (le site n'utilise que anon).
-- =============================================================================

BEGIN;

ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND (service IS NULL OR char_length(service) BETWEEN 1 AND 60)
    AND char_length(message) BETWEEN 10 AND 1000
);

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
    v_since    TIMESTAMPTZ := ((NOW() AT TIME ZONE 'Europe/Paris')::DATE)::TIMESTAMP AT TIME ZONE 'Europe/Paris';
    v_total    INT;
    v_kept     INT;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_service  TEXT := nullif(btrim(p_service), '');
    v_message  TEXT := nullif(btrim(regexp_replace(coalesce(p_message, ''), E'\r\n?', E'\n', 'g')), '');
BEGIN
    -- Champs obligatoires et formats (exception si invalide : la route du site a déjà validé).
    IF v_name IS NULL OR char_length(v_name) > 80 OR v_name ~ '[[:cntrl:]]'
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR replace(v_message, E'\n', '') ~ '[[:cntrl:]]'
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254
           OR v_email !~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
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

    -- Prestation : seulement une valeur propre de la liste réglée par le commerçant, sinon ignorée.
    IF v_service IS NOT NULL
       AND (char_length(v_service) > 60 OR v_service ~ '[[:cntrl:]]'
            OR NOT (jsonb_typeof(v_services) = 'array' AND v_services @> jsonb_build_array(v_service))) THEN
        v_service := NULL;
    END IF;

    -- Plafonds quotidiens (verrou : deux envois simultanés ne les dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('quote_requests:' || v_id::TEXT, 0));
    SELECT count(*), count(*) FILTER (WHERE q.status <> 'SPAM') INTO v_total, v_kept
    FROM public.quote_requests AS q
    WHERE q.business_id = v_id AND q.created_at >= v_since;

    IF v_total >= 100 THEN
        RETURN;
    END IF;

    INSERT INTO public.quote_requests (business_id, name, phone, email, service, message, status)
    VALUES (v_id, v_name, v_phone, v_email, v_service, v_message,
            CASE WHEN v_kept >= 20 THEN 'SPAM' ELSE 'NEW' END);
END;
$$;

REVOKE ALL ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
