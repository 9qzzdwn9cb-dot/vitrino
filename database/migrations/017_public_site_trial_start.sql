-- =============================================================================
-- Migration 017 — get_public_site renvoie aussi trial_started_at (mise en veille de l'essai à J+8).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. Une colonne de plus : trial_started_at = date de passage en TRIAL (businesses.status_changed_at),
--    NULL pour tout autre statut. Le site en déduit la veille à minuit (Paris) du jour J+8 ; le statut
--    en base ne change pas.
-- 2. AUCUN nouvel accès : le type de retour change, la fonction est donc recréée avec les mêmes
--    conditions et les mêmes droits qu'en 015 (EXECUTE : anon, service_role seulement).
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS get_public_site(TEXT, TEXT);
CREATE FUNCTION get_public_site(
    p_slug   TEXT DEFAULT NULL,
    p_domain TEXT DEFAULT NULL
)
RETURNS TABLE (slug TEXT, name TEXT, status TEXT, plan TEXT, site_config JSONB, custom_domain TEXT, niche TEXT, trial_started_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT b.slug, b.name, b.status, b.plan, b.site_config, b.custom_domain, b.niche,
           CASE WHEN b.status = 'TRIAL' THEN b.status_changed_at END
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND b.status IN ('GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'PAST_DUE')
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION get_public_site(TEXT, TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION get_public_site(TEXT, TEXT) TO anon, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
