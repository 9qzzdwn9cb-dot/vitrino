-- =============================================================================
-- Migration 032 — Une demande de droits RGPD survit à la suppression du commerce.
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- Registre RGPD, fiche 6 (décision du fondateur du 09/12/2026) : la trace d'une demande de droits est gardée
-- 5 ans après la réponse, même si le commerce est supprimé (purge d'un prospect, d'un ancien client, ou
-- suppression à la main). Avant chaque suppression d'un commerce, un déclencheur détache ses demandes de droits
-- (business_id = NULL) et garde seulement le nom du commerce en tête de la note, pour prouver à qui on a répondu.
-- Les autres engagements (modifications, retraits de contenu) partent avec le commerce, comme avant.
-- La purge quotidienne supprime les demandes de droits et les violations 5 ans après leur clôture (done_at).
-- RLS inchangée : aucune policy, aucun droit pour anon / authenticated.
-- =============================================================================

BEGIN;

ALTER TABLE commitments DROP CONSTRAINT IF EXISTS commitments_check;
ALTER TABLE commitments ADD CONSTRAINT commitments_check CHECK (
        kind IN ('MODIFICATION', 'CONTENT_REMOVAL', 'RIGHTS_REQUEST', 'DATA_BREACH')
    AND (business_id IS NOT NULL OR kind IN ('DATA_BREACH', 'RIGHTS_REQUEST'))
    AND due_at > received_at
    AND (note IS NULL OR char_length(note) BETWEEN 1 AND 500)
    AND (done_at IS NULL OR done_at >= received_at)
);

CREATE OR REPLACE FUNCTION public.keep_rights_requests()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    UPDATE public.commitments AS c
       SET business_id = NULL,
           message_id  = NULL,
           note        = left('Commerce supprimé : ' || OLD.name || coalesce(' — ' || c.note, ''), 500)
     WHERE c.business_id = OLD.id
       AND c.kind = 'RIGHTS_REQUEST';
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.keep_rights_requests() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS businesses_keep_rights_requests ON public.businesses;
CREATE TRIGGER businesses_keep_rights_requests
    BEFORE DELETE ON public.businesses
    FOR EACH ROW EXECUTE FUNCTION public.keep_rights_requests();

-- Purge des engagements clos (demandes de droits, violations) : lecture par date de clôture.
CREATE INDEX IF NOT EXISTS commitments_done_idx ON commitments (kind, done_at) WHERE done_at IS NOT NULL;

COMMIT;
