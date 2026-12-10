-- =============================================================================
-- Migration 015 — get_public_site renvoie aussi custom_domain et niche.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. Deux colonnes de plus, déjà publiques par nature :
--    - custom_domain : l'adresse même du site du client (URL canonique, noindex de la démo) ;
--    - niche : le métier affiché sur la page (type Schema.org précis : Bakery, Florist…).
-- 2. AUCUN nouvel accès : le type de retour change, la fonction est donc recréée avec les mêmes
--    conditions. EXECUTE retiré au rôle authenticated (le site n'utilise que anon), comme en 013.
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS get_public_site(TEXT, TEXT);
CREATE FUNCTION get_public_site(
    p_slug   TEXT DEFAULT NULL,
    p_domain TEXT DEFAULT NULL
)
RETURNS TABLE (slug TEXT, name TEXT, status TEXT, plan TEXT, site_config JSONB, custom_domain TEXT, niche TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT b.slug, b.name, b.status, b.plan, b.site_config, b.custom_domain, b.niche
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
