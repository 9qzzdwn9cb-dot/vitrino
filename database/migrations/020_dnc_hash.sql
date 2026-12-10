-- =============================================================================
-- Migration 020 — Liste d'opposition hachée (do_not_contact).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- Avant : SIREN, SIRET, fiche Google et téléphone (9 derniers chiffres) stockés en clair.
-- Après : chaque valeur est remplacée par son empreinte HMAC-SHA256 (64 caractères hexadécimaux), calculée avec
-- une clé secrète aléatoire qui ne quitte jamais la base. Un simple SHA-256 ne protégerait rien : il n'existe
-- qu'un milliard de SIREN ou de numéros possibles, testables en quelques minutes.
--
--   1. table dnc_secret : la clé (32 octets aléatoires), dans le schéma public pour être incluse dans la sauvegarde
--      nocturne (pg_dump --schema=public) ; RLS, aucune policy, REVOKE à anon, authenticated ET service_role :
--      seules les fonctions ci-dessous (SECURITY DEFINER) la lisent ;
--   2. dnc_digest(kind, value) : empreinte d'une valeur déjà normalisée, interne (aucun EXECUTE accordé) ;
--   3. conversion des lignes existantes, puis contrainte de format « 64 hexadécimaux » ;
--   4. déclencheur BEFORE INSERT : les écrivains (record_opt_out, purge) continuent d'envoyer la valeur en clair,
--      elle est vérifiée puis remplacée par son empreinte avant l'écriture ;
--   5. dnc_digests(kinds[], values[]) : empreintes d'un lot de valeurs, pour comparer côté backend et QG.
--      EXECUTE accordé au seul service_role (NOUVEAU GRANT, validé par le fondateur à l'étape 61).
--
-- Ordre de mise en service : appliquer cette migration PUIS lancer immédiatement le nouveau code (backend + QG).
-- Entre les deux, l'ancien code compare des valeurs en clair à des empreintes : il ne bloquerait plus personne.
-- Ne lancer ni Hunter ni Outreach entre la migration et le nouveau code.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 1. Clé secrète ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dnc_secret (
    id         BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    key        BYTEA NOT NULL CHECK (octet_length(key) = 32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.dnc_secret ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dnc_secret FROM anon, authenticated, service_role;
-- Valeur insérée ici (pas en DEFAULT de colonne) : la restauration d'une sauvegarde ne dépend pas de pgcrypto.
INSERT INTO public.dnc_secret (id, key) VALUES (TRUE, extensions.gen_random_bytes(32)) ON CONFLICT (id) DO NOTHING;

-- 2. Empreinte d'une valeur ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.dnc_digest(p_kind TEXT, p_value TEXT)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_key BYTEA;
BEGIN
    IF p_kind NOT IN ('siren', 'siret', 'place_id', 'phone') THEN
        RAISE EXCEPTION 'invalid dnc kind' USING ERRCODE = '22023';
    END IF;
    IF p_value IS NULL
       OR (p_kind = 'siren' AND p_value !~ '^[0-9]{9}$')
       OR (p_kind = 'siret' AND p_value !~ '^[0-9]{14}$')
       OR (p_kind = 'phone' AND p_value !~ '^[0-9]{9}$')
       OR (p_kind = 'place_id' AND char_length(p_value) NOT BETWEEN 1 AND 300) THEN
        RAISE EXCEPTION 'invalid dnc value' USING ERRCODE = '22023';
    END IF;
    SELECT s.key INTO v_key FROM public.dnc_secret AS s WHERE s.id;
    IF v_key IS NULL THEN
        RAISE EXCEPTION 'dnc secret missing' USING ERRCODE = '55000';  -- échec fermé
    END IF;
    -- Le type préfixe la valeur : un SIREN et une clé téléphone (9 chiffres tous deux) n'ont jamais la même empreinte.
    RETURN encode(extensions.hmac(convert_to(p_kind || ':' || p_value, 'UTF8'), v_key, 'sha256'), 'hex');
END;
$$;
REVOKE ALL ON FUNCTION public.dnc_digest(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- 3. Conversion des lignes existantes -------------------------------------------
-- L'ancienne contrainte (valeurs en chiffres) interdirait l'écriture des empreintes : elle est retirée d'abord.
ALTER TABLE public.do_not_contact DROP CONSTRAINT IF EXISTS do_not_contact_formats;

-- Idempotent : une valeur déjà convertie (64 hexadécimaux) n'est pas re-hachée.
UPDATE public.do_not_contact SET siren = public.dnc_digest('siren', siren)
 WHERE siren IS NOT NULL AND siren !~ '^[0-9a-f]{64}$';
UPDATE public.do_not_contact SET siret = public.dnc_digest('siret', siret)
 WHERE siret IS NOT NULL AND siret !~ '^[0-9a-f]{64}$';
UPDATE public.do_not_contact SET phone = public.dnc_digest('phone', phone)
 WHERE phone IS NOT NULL AND phone !~ '^[0-9a-f]{64}$';
UPDATE public.do_not_contact SET place_id = public.dnc_digest('place_id', place_id)
 WHERE place_id IS NOT NULL AND place_id !~ '^[0-9a-f]{64}$';

ALTER TABLE public.do_not_contact ADD CONSTRAINT do_not_contact_formats CHECK (
        (siren IS NULL OR siren ~ '^[0-9a-f]{64}$')
    AND (siret IS NULL OR siret ~ '^[0-9a-f]{64}$')
    AND (phone IS NULL OR phone ~ '^[0-9a-f]{64}$')
    AND (place_id IS NULL OR place_id ~ '^[0-9a-f]{64}$')
);

-- 4. Hachage à l'écriture ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.do_not_contact_hash()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    -- Les écrivains envoient la valeur en clair : une valeur invalide est refusée (dnc_digest lève).
    -- Une valeur déjà hachée (64 hexadécimaux, ex. restauration en données seules) est gardée telle quelle.
    IF NEW.siren IS NOT NULL AND NEW.siren !~ '^[0-9a-f]{64}$' THEN NEW.siren := public.dnc_digest('siren', NEW.siren); END IF;
    IF NEW.siret IS NOT NULL AND NEW.siret !~ '^[0-9a-f]{64}$' THEN NEW.siret := public.dnc_digest('siret', NEW.siret); END IF;
    IF NEW.phone IS NOT NULL AND NEW.phone !~ '^[0-9a-f]{64}$' THEN NEW.phone := public.dnc_digest('phone', NEW.phone); END IF;
    IF NEW.place_id IS NOT NULL AND NEW.place_id !~ '^[0-9a-f]{64}$' THEN NEW.place_id := public.dnc_digest('place_id', NEW.place_id); END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.do_not_contact_hash() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS do_not_contact_hash ON public.do_not_contact;
CREATE TRIGGER do_not_contact_hash
    BEFORE INSERT ON public.do_not_contact
    FOR EACH ROW EXECUTE FUNCTION public.do_not_contact_hash();

-- 5. Empreintes d'un lot (comparaison côté backend et QG) ----------------------
CREATE OR REPLACE FUNCTION public.dnc_digests(p_kinds TEXT[], p_values TEXT[])
RETURNS TABLE (kind TEXT, value TEXT, digest TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF p_kinds IS NULL OR p_values IS NULL
       OR cardinality(p_kinds) <> cardinality(p_values) OR cardinality(p_kinds) > 5000 THEN
        RAISE EXCEPTION 'invalid dnc batch' USING ERRCODE = '22023';
    END IF;
    -- Une valeur invalide fait échouer tout le lot : l'appelant normalise avant d'appeler (échec fermé).
    RETURN QUERY
        SELECT u.k, u.v, public.dnc_digest(u.k, u.v)
        FROM unnest(p_kinds, p_values) AS u(k, v);
END;
$$;
REVOKE ALL ON FUNCTION public.dnc_digests(TEXT[], TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dnc_digests(TEXT[], TEXT[]) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
