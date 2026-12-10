-- =============================================================================
-- Migration 009 — CRM : contact, journal, relances, mémoire client, historique des statuts,
-- liste d'opposition durable (RGPD : purge des prospects inactifs sans perdre les « STOP »).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Toutes les tables : RLS activée sans policy + REVOKE (seul le backend / le QG, clé secrète, y accède).
-- =============================================================================

-- 1. Contact et étiquettes sur la fiche commerce.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS contact_name TEXT;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS best_time TEXT;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_crm_lengths;
ALTER TABLE businesses ADD CONSTRAINT businesses_crm_lengths CHECK (
        (contact_name IS NULL OR char_length(contact_name) <= 120)
    AND (best_time IS NULL OR char_length(best_time) <= 120)
    AND cardinality(tags) <= 10
);

-- Nom du gérant pré-rempli depuis le registre (API Recherche d'Entreprises, collecté par le Hunter).
UPDATE businesses
SET contact_name = left(raw_data->'legal'->>'director', 120)
WHERE contact_name IS NULL
  AND coalesce(raw_data->'legal'->>'director', '') <> '';


-- 2. Historique des changements de statut (alimente le journal).
CREATE TABLE IF NOT EXISTS status_history (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    from_status  TEXT,
    to_status    TEXT NOT NULL,
    changed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS status_history_business_idx ON status_history (business_id, changed_at DESC);
ALTER TABLE status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON status_history FROM anon, authenticated;

CREATE OR REPLACE FUNCTION log_status_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO public.status_history (business_id, from_status, to_status)
        VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status);
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS businesses_log_status ON businesses;
CREATE TRIGGER businesses_log_status
    AFTER INSERT OR UPDATE OF status ON businesses
    FOR EACH ROW EXECUTE FUNCTION log_status_change();


-- 3. Journal manuel (appels, notes, passages en boutique…). Les SMS, visites, générations,
--    modifications et statuts viennent de leurs propres tables et sont fusionnés à l'affichage.
CREATE TABLE IF NOT EXISTS crm_events (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,                      -- NOTE | CALL | SMS | EMAIL | VISIT | OTHER
    content      TEXT NOT NULL,
    occurred_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT crm_events_kind_check CHECK (kind IN ('NOTE', 'CALL', 'SMS', 'EMAIL', 'VISIT', 'OTHER')),
    CONSTRAINT crm_events_content_length CHECK (char_length(content) BETWEEN 1 AND 4000)
);
CREATE INDEX IF NOT EXISTS crm_events_business_idx ON crm_events (business_id, occurred_at DESC);
ALTER TABLE crm_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm_events FROM anon, authenticated;


-- 4. Relances datées (remontent dans « Aujourd'hui » le jour venu).
CREATE TABLE IF NOT EXISTS follow_ups (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    due_at       TIMESTAMPTZ NOT NULL,
    note         TEXT NOT NULL,
    done_at      TIMESTAMPTZ,
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT follow_ups_note_length CHECK (char_length(note) BETWEEN 1 AND 500)
);
CREATE INDEX IF NOT EXISTS follow_ups_open_idx ON follow_ups (due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS follow_ups_business_idx ON follow_ups (business_id, due_at);
ALTER TABLE follow_ups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON follow_ups FROM anon, authenticated;


-- 5. Mémoire client : faits courts lus par le Concierge (ACTIVE uniquement).
--    PROPOSED = suggéré par un agent, en attente de validation de l'admin.
CREATE TABLE IF NOT EXISTS client_facts (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    fact         TEXT NOT NULL,
    category     TEXT NOT NULL DEFAULT 'INFO',       -- HORAIRES | PREFERENCE | INTERDIT | INFO
    source       TEXT NOT NULL DEFAULT 'ADMIN',      -- ADMIN | CONCIERGE
    status       TEXT NOT NULL DEFAULT 'ACTIVE',     -- ACTIVE | PROPOSED | ARCHIVED
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT client_facts_fact_length CHECK (char_length(fact) BETWEEN 1 AND 300),
    CONSTRAINT client_facts_category_check CHECK (category IN ('HORAIRES', 'PREFERENCE', 'INTERDIT', 'INFO')),
    CONSTRAINT client_facts_source_check CHECK (source IN ('ADMIN', 'CONCIERGE')),
    CONSTRAINT client_facts_status_check CHECK (status IN ('ACTIVE', 'PROPOSED', 'ARCHIVED'))
);
CREATE INDEX IF NOT EXISTS client_facts_business_idx ON client_facts (business_id, status);
ALTER TABLE client_facts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_facts FROM anon, authenticated;

DROP TRIGGER IF EXISTS client_facts_set_updated_at ON client_facts;
CREATE TRIGGER client_facts_set_updated_at
    BEFORE UPDATE ON client_facts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();


-- 6. Liste d'opposition / de contact durable. Survit à la purge RGPD d'un prospect, pour que
--    l'entreprise ne soit jamais recontactée (règles §7 : un seul contact par SIREN, STOP définitif).
--    Données minimales : SIREN et/ou téléphone, motif, date.
CREATE TABLE IF NOT EXISTS do_not_contact (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    siren       TEXT,
    phone       TEXT,
    reason      TEXT NOT NULL,                       -- OPT_OUT | CONTACTED
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT do_not_contact_reason_check CHECK (reason IN ('OPT_OUT', 'CONTACTED')),
    CONSTRAINT do_not_contact_key CHECK (siren IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS do_not_contact_siren_uidx ON do_not_contact (siren, reason) WHERE siren IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS do_not_contact_phone_uidx ON do_not_contact (phone, reason) WHERE phone IS NOT NULL;
ALTER TABLE do_not_contact ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON do_not_contact FROM anon, authenticated;
