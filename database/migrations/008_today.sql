-- =============================================================================
-- Migration 008 — Page « Aujourd'hui » : date de changement de statut + visites des démos
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Les commerces existants reçoivent created_at comme date de changement de statut : un commerce déjà
-- « En essai » doit être corrigé à la main (UPDATE businesses SET status_changed_at = '<début réel>' ...).
-- record_visit est appelable avec la clé publique : un tiers peut gonfler les compteurs (risque accepté,
-- enjeu faible ; plafond 5000/jour/site). Les compteurs sont des sessions d'onglet, pas des personnes.
-- =============================================================================

-- 1. Date du dernier changement de statut (fin d'essai = passage en TRIAL + 7 jours).
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
UPDATE businesses SET status_changed_at = created_at WHERE status_changed_at IS NULL;
ALTER TABLE businesses ALTER COLUMN status_changed_at SET DEFAULT NOW();
ALTER TABLE businesses ALTER COLUMN status_changed_at SET NOT NULL;

CREATE OR REPLACE FUNCTION set_status_changed_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.status_changed_at := NOW();
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS businesses_status_changed_at ON businesses;
CREATE TRIGGER businesses_status_changed_at
    BEFORE UPDATE OF status ON businesses
    FOR EACH ROW EXECUTE FUNCTION set_status_changed_at();


-- 2. Visites des sites de démo : un compteur par site et par jour (heure de Paris).
--    Aucune donnée personnelle : ni IP, ni cookie, ni identifiant de visiteur.
CREATE TABLE IF NOT EXISTS site_visits (
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    day          DATE NOT NULL,
    visits       INT NOT NULL DEFAULT 0 CHECK (visits >= 0),
    last_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_id, day)
);

ALTER TABLE site_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON site_visits FROM anon, authenticated;

-- Seul point d'écriture public : +1 visite pour un site publié (appelé par le site-template
-- avec la clé publishable). Plafond de 5000 visites/jour/site contre le gonflage abusif.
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
      AND b.status IN ('GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE')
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
