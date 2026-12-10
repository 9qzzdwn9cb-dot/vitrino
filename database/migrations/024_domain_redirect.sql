-- =============================================================================
-- Migration 024 — Redirection 301 de la démo d'un client vers son domaine, après confirmation du branchement.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. businesses.custom_domain_confirmed_at : date à laquelle le fondateur a confirmé le branchement
--    (DNS « Branché » ET HTTPS joignable, vérifiés par le backend). NULL = pas de redirection.
-- 2. Déclencheur : tout changement (ou retrait) de custom_domain remet la confirmation à NULL,
--    quel que soit l'auteur (QG, purge RGPD, SQL Editor).
-- 3. get_public_site renvoie en plus domain_redirect (booléen) : VRAI seulement si un domaine est
--    enregistré, confirmé, et le statut TRIAL, ACTIVE ou PAST_DUE. Aucune date ni autre donnée exposée.
-- 4. AUCUN nouvel accès : le type de retour change, la fonction est donc recréée avec les mêmes
--    conditions et les mêmes droits qu'en 017 (EXECUTE : anon, service_role seulement).
-- =============================================================================

BEGIN;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS custom_domain_confirmed_at TIMESTAMPTZ;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_domain_confirmed_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_domain_confirmed_check
    CHECK (custom_domain_confirmed_at IS NULL OR custom_domain IS NOT NULL);

CREATE OR REPLACE FUNCTION reset_custom_domain_confirmation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.custom_domain IS DISTINCT FROM OLD.custom_domain THEN
        NEW.custom_domain_confirmed_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION reset_custom_domain_confirmation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS businesses_reset_domain_confirmation ON businesses;
CREATE TRIGGER businesses_reset_domain_confirmation
    BEFORE UPDATE OF custom_domain ON businesses
    FOR EACH ROW EXECUTE FUNCTION reset_custom_domain_confirmation();

DROP FUNCTION IF EXISTS get_public_site(TEXT, TEXT);
CREATE FUNCTION get_public_site(
    p_slug   TEXT DEFAULT NULL,
    p_domain TEXT DEFAULT NULL
)
RETURNS TABLE (slug TEXT, name TEXT, status TEXT, plan TEXT, site_config JSONB, custom_domain TEXT, niche TEXT,
               trial_started_at TIMESTAMPTZ, domain_redirect BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT b.slug, b.name, b.status, b.plan, b.site_config, b.custom_domain, b.niche,
           CASE WHEN b.status = 'TRIAL' THEN b.status_changed_at END,
           (b.custom_domain IS NOT NULL
            AND b.custom_domain_confirmed_at IS NOT NULL
            AND b.status IN ('TRIAL', 'ACTIVE', 'PAST_DUE'))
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
