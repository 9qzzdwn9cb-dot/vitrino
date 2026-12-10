-- =============================================================================
-- Migration 014 — Clics d'intention anonymes sur les sites (Appeler, Itinéraire, Réserver, Contact).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- 1. Table site_clicks : un compteur par site, par jour (heure de Paris) et par type de clic.
--    Aucune donnée personnelle : ni IP, ni cookie, ni identifiant de visiteur.
--    RLS activée, AUCUNE policy, aucun droit pour anon / authenticated.
-- 2. Fonction record_click : SEUL nouvel accès public (EXECUTE pour anon uniquement), sur le modèle
--    de record_visit : mêmes statuts servis, type contrôlé, plafond de 2000 par jour et par type,
--    ne renvoie rien.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS site_clicks (
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    day          DATE NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('CALL', 'DIRECTIONS', 'BOOKING', 'CONTACT')),
    clicks       INT NOT NULL DEFAULT 0 CHECK (clicks >= 0),
    last_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_id, day, kind)
);

ALTER TABLE site_clicks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON site_clicks FROM anon, authenticated;

CREATE OR REPLACE FUNCTION record_click(
    p_slug   TEXT,
    p_domain TEXT,
    p_kind   TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF p_kind IS NULL OR p_kind NOT IN ('CALL', 'DIRECTIONS', 'BOOKING', 'CONTACT') THEN
        RETURN;
    END IF;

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

    INSERT INTO public.site_clicks AS c (business_id, day, kind, clicks, last_at)
    VALUES (v_id, (NOW() AT TIME ZONE 'Europe/Paris')::DATE, p_kind, 1, NOW())
    ON CONFLICT (business_id, day, kind) DO UPDATE
        SET clicks = c.clicks + 1, last_at = NOW()
        WHERE c.clicks < 2000;
END;
$$;

REVOKE ALL ON FUNCTION record_click(TEXT, TEXT, TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION record_click(TEXT, TEXT, TEXT) TO anon, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
