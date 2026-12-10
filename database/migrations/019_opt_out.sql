-- =============================================================================
-- Migration 019 — Opposition en ligne depuis une démo (« Ne plus être contacté »).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- Fonction record_opt_out : NOUVEL accès public (EXECUTE pour anon, comme record_click).
-- Elle n'agit que sur un PROSPECT (GENERATED / READY_TO_SEND) et :
--   1. ajoute les lignes OPT_OUT de do_not_contact : clé téléphone (9 chiffres), fiche Google, et le SIREN entier
--      SEULEMENT si le SIRET est vérifié (siret_status = 'VERIFIED') : un clic anonyme ne doit pas bloquer à vie
--      une entreprise tierce mal rattachée ;
--   2. note l'opposition au journal CRM (created_by = 'opt_out_page', contenu reconnu par la détection STOP) ;
--   3. rejette les brouillons de message encore en attente ;
--   4. retire la démo (statut DISCARDED ; status_history est rempli par le trigger existant).
-- Elle renvoie TRUE si une démo a été retirée (le site-template n'expire alors que ce cache), FALSE sinon.
-- L'existence d'une démo est de toute façon visible publiquement (GET sur son sous-domaine).
-- Un appel répété est sans effet (doublons ignorés, commerce déjà DISCARDED).
-- =============================================================================

BEGIN;

-- Première version (RETURNS VOID) : le type de retour change, il faut la supprimer d'abord.
DROP FUNCTION IF EXISTS record_opt_out(TEXT);

CREATE FUNCTION record_opt_out(p_slug TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id     UUID;
    v_siren  TEXT;
    v_phone  TEXT;
    v_place  TEXT;
BEGIN
    IF p_slug IS NULL OR char_length(p_slug) > 100 THEN
        RETURN FALSE;
    END IF;

    SELECT b.id,
           CASE WHEN b.siret ~ '^[0-9]{14}$' AND b.siret_status = 'VERIFIED' THEN left(b.siret, 9) END,
           CASE WHEN char_length(regexp_replace(coalesce(b.phone, ''), '[^0-9]', '', 'g')) >= 9
                THEN right(regexp_replace(b.phone, '[^0-9]', '', 'g'), 9) END,
           nullif(left(b.raw_data->>'google_place_id', 300), '')
      INTO v_id, v_siren, v_phone, v_place
    FROM public.businesses AS b
    WHERE b.slug = lower(p_slug)
      AND b.status IN ('GENERATED', 'READY_TO_SEND')
    LIMIT 1
    FOR UPDATE;

    IF v_id IS NULL THEN
        RETURN FALSE;
    END IF;

    -- Une ligne par clé, comme scripts/purge_prospects.py (index uniques partiels par colonne).
    IF v_siren IS NOT NULL THEN
        INSERT INTO public.do_not_contact (siren, reason) VALUES (v_siren, 'OPT_OUT') ON CONFLICT DO NOTHING;
    END IF;
    IF v_phone IS NOT NULL THEN
        INSERT INTO public.do_not_contact (phone, reason) VALUES (v_phone, 'OPT_OUT') ON CONFLICT DO NOTHING;
    END IF;
    IF v_place IS NOT NULL THEN
        INSERT INTO public.do_not_contact (place_id, reason) VALUES (v_place, 'OPT_OUT') ON CONFLICT DO NOTHING;
    END IF;

    INSERT INTO public.crm_events (business_id, kind, content, created_by)
    VALUES (v_id, 'OTHER',
            'STOP (page démo) : opposition reçue via le lien « Ne plus être contacté ». Démo retirée.'
            || CASE WHEN v_siren IS NULL THEN ' SIREN non bloqué (SIRET absent ou à vérifier).' ELSE '' END,
            'opt_out_page');

    UPDATE public.agent_tasks
       SET status = 'REJECTED'
     WHERE business_id = v_id
       AND action_type = 'SEND_MESSAGE'
       AND status IN ('PENDING_APPROVAL', 'APPROVED');

    UPDATE public.businesses SET status = 'DISCARDED' WHERE id = v_id;
    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION record_opt_out(TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION record_opt_out(TEXT) TO anon, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
