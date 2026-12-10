-- =============================================================================
-- Migration 010 — Liste d'opposition par établissement, statut PAST_DUE, formule (plan).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. do_not_contact : CONTACTED bloque désormais l'ÉTABLISSEMENT (SIRET, fiche Google, téléphone)
--    pendant 3 ans ; OPT_OUT continue de bloquer tout le SIREN, sans limite de durée.
--    Les anciennes lignes CONTACTED (SIREN seul) restent valables jusqu'à leur expiration.
-- 2. businesses.status : + PAST_DUE (paiement échoué : le site reste en ligne).
-- 3. businesses.plan : ESSENTIEL | PREMIUM (NULL = Essentiel). Décide du badge pour les clients.
-- 4. get_public_site renvoie aussi `plan` et sert PAST_DUE ; record_visit compte PAST_DUE.
--    Changement de type de retour : DROP puis CREATE, avec EXACTEMENT les mêmes droits qu'avant
--    (REVOKE PUBLIC, EXECUTE pour anon / authenticated / service_role). Aucun nouvel accès.
-- =============================================================================

BEGIN;

-- 1. Liste d'opposition par établissement -------------------------------------
ALTER TABLE do_not_contact ADD COLUMN IF NOT EXISTS siret TEXT;
ALTER TABLE do_not_contact ADD COLUMN IF NOT EXISTS place_id TEXT;

ALTER TABLE do_not_contact DROP CONSTRAINT IF EXISTS do_not_contact_key;
ALTER TABLE do_not_contact ADD CONSTRAINT do_not_contact_key
    CHECK (siren IS NOT NULL OR phone IS NOT NULL OR siret IS NOT NULL OR place_id IS NOT NULL);

ALTER TABLE do_not_contact DROP CONSTRAINT IF EXISTS do_not_contact_formats;
ALTER TABLE do_not_contact ADD CONSTRAINT do_not_contact_formats CHECK (
        (siren IS NULL OR siren ~ '^[0-9]{9}$')
    AND (siret IS NULL OR siret ~ '^[0-9]{14}$')
    AND (phone IS NULL OR phone ~ '^[0-9]{9}$')
    AND (place_id IS NULL OR char_length(place_id) BETWEEN 1 AND 300)
) NOT VALID;  -- NOT VALID : ne bloque pas la migration si une ancienne ligne est hors format

CREATE UNIQUE INDEX IF NOT EXISTS do_not_contact_siret_uidx
    ON do_not_contact (siret, reason) WHERE siret IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS do_not_contact_place_uidx
    ON do_not_contact (place_id, reason) WHERE place_id IS NOT NULL;


-- 2. Statut PAST_DUE ------------------------------------------------------------
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_status_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_status_check
    CHECK (status IN ('SCRAPED', 'GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'CHURNED', 'DISCARDED'));


-- 3. Formule --------------------------------------------------------------------
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS plan TEXT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_plan_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_plan_check
    CHECK (plan IS NULL OR plan IN ('ESSENTIEL', 'PREMIUM'));


-- 4. Fonctions publiques ----------------------------------------------------------
DROP FUNCTION IF EXISTS get_public_site(TEXT, TEXT);
CREATE FUNCTION get_public_site(
    p_slug   TEXT DEFAULT NULL,
    p_domain TEXT DEFAULT NULL
)
RETURNS TABLE (slug TEXT, name TEXT, status TEXT, plan TEXT, site_config JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT b.slug, b.name, b.status, b.plan, b.site_config
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND b.status IN ('GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'PAST_DUE')
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION get_public_site(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_public_site(TEXT, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION record_visit(
    p_slug   TEXT DEFAULT NULL,
    p_domain TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id UUID;
BEGIN
    SELECT b.id INTO v_id
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND b.status IN ('GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'PAST_DUE')
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;

    IF v_id IS NULL THEN
        RETURN;
    END IF;

    INSERT INTO public.site_visits AS s (business_id, day, visits, last_at)
    VALUES (v_id, (NOW() AT TIME ZONE 'Europe/Paris')::DATE, 1, NOW())
    ON CONFLICT (business_id, day) DO UPDATE
        SET visits = s.visits + 1, last_at = NOW()
        WHERE s.visits < 5000;
END;
$$;

REVOKE ALL ON FUNCTION record_visit(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_visit(TEXT, TEXT) TO anon, authenticated, service_role;

-- PostgREST : recharger le schéma (nouvelle signature de get_public_site).
NOTIFY pgrst, 'reload schema';

COMMIT;
