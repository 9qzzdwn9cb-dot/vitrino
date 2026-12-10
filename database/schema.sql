-- =============================================================================
-- Vitro — schéma PostgreSQL (Supabase)
-- Idempotent : peut être rejoué dans l'éditeur SQL de Supabase.
-- =============================================================================

-- gen_random_uuid() est natif depuis PostgreSQL 13 (Supabase : PG15+).


-- -----------------------------------------------------------------------------
-- businesses : un commerçant = un site (démo, essai ou payant)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS businesses (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug                TEXT UNIQUE NOT NULL,
    name                TEXT NOT NULL,
    niche               TEXT NOT NULL,
    phone               TEXT,
    email               TEXT,
    address             TEXT,
    siret               TEXT,
    old_website_url     TEXT,
    audit_score         INT,
    status              TEXT NOT NULL DEFAULT 'SCRAPED',  -- + DISCARDED (migration 003)
    site_config         JSONB,
    custom_domain       TEXT UNIQUE,
    stripe_customer_id  TEXT UNIQUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Le slug devient un label DNS : [slug].vitro.test (max 63 caractères).
    CONSTRAINT businesses_slug_format
        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 63),
    CONSTRAINT businesses_status_check
        CHECK (status IN ('SCRAPED', 'GENERATED', 'READY_TO_SEND', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'CHURNED', 'DISCARDED')),
    CONSTRAINT businesses_audit_score_range
        CHECK (audit_score IS NULL OR audit_score BETWEEN 0 AND 100),
    CONSTRAINT businesses_siret_format
        CHECK (siret IS NULL OR siret ~ '^[0-9]{14}$'),
    -- Le middleware compare le Host entrant en minuscules.
    CONSTRAINT businesses_custom_domain_lowercase
        CHECK (custom_domain IS NULL OR custom_domain = lower(custom_domain)),
    CONSTRAINT businesses_site_config_object
        CHECK (site_config IS NULL OR jsonb_typeof(site_config) = 'object')
);

CREATE INDEX IF NOT EXISTS businesses_status_idx ON businesses (status);


-- -----------------------------------------------------------------------------
-- agent_tasks : file Human-in-the-Loop (approbation avant exécution)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_tasks (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID REFERENCES businesses (id) ON DELETE CASCADE,
    agent_name   TEXT NOT NULL,
    action_type  TEXT NOT NULL,
    payload      JSONB,
    status       TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT agent_tasks_agent_name_check
        CHECK (agent_name IN ('HUNTER', 'COPYWRITER', 'OUTREACH', 'CONCIERGE')),
    CONSTRAINT agent_tasks_status_check
        CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED', 'REJECTED'))
);

CREATE INDEX IF NOT EXISTS agent_tasks_status_created_idx ON agent_tasks (status, created_at);
CREATE INDEX IF NOT EXISTS agent_tasks_business_idx ON agent_tasks (business_id);


-- -----------------------------------------------------------------------------
-- messages : historique des échanges par commerçant
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID REFERENCES businesses (id) ON DELETE CASCADE,
    direction    TEXT NOT NULL,
    channel      TEXT NOT NULL,
    content      TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT messages_direction_check CHECK (direction IN ('OUTBOUND', 'INBOUND')),
    CONSTRAINT messages_channel_check   CHECK (channel IN ('SMS', 'WHATSAPP', 'EMAIL'))
);

CREATE INDEX IF NOT EXISTS messages_business_created_idx ON messages (business_id, created_at);

-- Migration 016 : étape de la séquence d'essai WhatsApp (J0…J7), comptée pour l'essai en cours seulement.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sequence_step TEXT;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_sequence_step_check;
ALTER TABLE messages ADD CONSTRAINT messages_sequence_step_check
    CHECK (sequence_step IS NULL OR (sequence_step IN ('J0', 'J1', 'J3', 'J5', 'J7') AND direction = 'OUTBOUND'));
CREATE INDEX IF NOT EXISTS messages_sequence_step_idx
    ON messages (business_id, created_at) WHERE sequence_step IS NOT NULL;


-- -----------------------------------------------------------------------------
-- updated_at automatique sur businesses
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS businesses_set_updated_at ON businesses;
CREATE TRIGGER businesses_set_updated_at
    BEFORE UPDATE ON businesses
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();


-- -----------------------------------------------------------------------------
-- Sécurité : RLS activé, AUCUNE policy publique.
-- -> anon / authenticated (clé publishable) ne peuvent rien lire ni écrire directement.
-- -> le backend utilise la clé secrète sb_secret_... (rôle service_role, qui contourne le RLS).
-- -----------------------------------------------------------------------------
ALTER TABLE businesses  ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages    ENABLE ROW LEVEL SECURITY;


-- -----------------------------------------------------------------------------
-- Lecture publique contrôlée pour site-template
-- Seul point d'entrée accessible avec la clé publishable (rôle anon). N'expose QUE les champs
-- nécessaires au rendu (jamais téléphone brut, email, Stripe, etc. hors
-- site_config). Recherche par slug OU par domaine personnalisé.
-- Sites servis : GENERATED, READY_TO_SEND, TRIAL, ACTIVE, PAST_DUE
-- (SCRAPED n'a pas encore de site_config ; CHURNED est coupé).
-- -----------------------------------------------------------------------------
-- (Migration 010 : + PAST_DUE, + colonne plan ; DROP car le type de retour a changé.)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS plan TEXT;  -- contrainte : voir reprise de la migration 010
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


-- -----------------------------------------------------------------------------
-- Défense en profondeur : retirer tout droit direct sur les tables aux rôles
-- publics. Même si une policy RLS était ajoutée par erreur, la clé publishable
-- ne pourrait toujours pas lire/écrire ces tables (seul get_public_site reste).
-- -----------------------------------------------------------------------------
REVOKE ALL ON businesses, agent_tasks, messages FROM anon, authenticated;


-- =============================================================================
-- (Reprise de migrations/002_agents_and_raw_data.sql)

-- Données brutes collectées par le Hunter (fiche Google Maps, avis, SIRET…).
-- Entrée du Copywriter, validée par backend/schemas/raw_business.py.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS raw_data JSONB;


-- -----------------------------------------------------------------------------
-- agents : chaque agent IA est une fiche modifiable depuis le dashboard
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agents (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                     TEXT UNIQUE NOT NULL,          -- identifiant technique : COPYWRITER…
    display_name             TEXT NOT NULL,
    role                     TEXT NOT NULL,                 -- description courte de la mission
    instructions             TEXT NOT NULL DEFAULT '',      -- consignes éditables (ajoutées au prompt de base)
    instructions_updated_by  TEXT,                          -- auteur de la dernière modification
    model                    TEXT,                          -- NULL = modèle par défaut du backend
    enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT agents_name_format CHECK (name ~ '^[A-Z][A-Z_]{1,39}$'),
    CONSTRAINT agents_instructions_length CHECK (char_length(instructions) <= 4000)
);

-- Historique des consignes : chaque modification est conservée (retour arrière possible).
CREATE TABLE IF NOT EXISTS agent_instruction_versions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id      UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    instructions  TEXT NOT NULL,
    author        TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_instruction_versions_agent_idx
    ON agent_instruction_versions (agent_id, created_at DESC);

-- Groupes d'agents (ex. « Prospection », « Production »).
CREATE TABLE IF NOT EXISTS agent_groups (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT UNIQUE NOT NULL,
    description  TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_group_members (
    group_id  UUID NOT NULL REFERENCES agent_groups (id) ON DELETE CASCADE,
    agent_id  UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, agent_id)
);


-- -----------------------------------------------------------------------------
-- updated_at + versionnage automatique des consignes
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS agents_set_updated_at ON agents;
CREATE TRIGGER agents_set_updated_at
    BEFORE UPDATE ON agents
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION record_agent_instructions_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.instructions IS DISTINCT FROM OLD.instructions THEN
        INSERT INTO public.agent_instruction_versions (agent_id, instructions, author)
        VALUES (NEW.id, NEW.instructions, NEW.instructions_updated_by);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agents_record_instructions_version ON agents;
CREATE TRIGGER agents_record_instructions_version
    AFTER INSERT OR UPDATE OF instructions ON agents
    FOR EACH ROW EXECUTE FUNCTION record_agent_instructions_version();


-- -----------------------------------------------------------------------------
-- Sécurité : même régime que les autres tables (backend service_role uniquement)
-- -----------------------------------------------------------------------------
ALTER TABLE agents                     ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_instruction_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_groups               ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_group_members        ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agents, agent_instruction_versions, agent_groups, agent_group_members FROM anon, authenticated;


-- -----------------------------------------------------------------------------
-- Équipe initiale
-- -----------------------------------------------------------------------------
INSERT INTO agents (name, display_name, role, instructions_updated_by) VALUES
    ('HUNTER',     'Hunter',     'Trouve des commerces locaux au site absent ou obsolète (Google Maps, PageSpeed, SIRET).', 'seed'),
    ('COPYWRITER', 'Copywriter', 'Rédige le contenu vendeur du site d''un commerçant à partir de ses données réelles.',    'seed'),
    ('OUTREACH',   'Outreach',   'Prépare les messages de prospection personnalisés, soumis à validation.',             'seed'),
    ('CONCIERGE',  'Concierge',  'Applique les demandes de modification des clients actifs, soumises à validation.',     'seed')
ON CONFLICT (name) DO NOTHING;

INSERT INTO agent_groups (name, description) VALUES
    ('Prospection', 'Trouver et contacter de nouveaux commerçants'),
    ('Production',  'Créer et maintenir les sites')
ON CONFLICT (name) DO NOTHING;

INSERT INTO agent_group_members (group_id, agent_id)
SELECT g.id, a.id
FROM agent_groups g
JOIN agents a ON (g.name = 'Prospection' AND a.name IN ('HUNTER', 'OUTREACH'))
              OR (g.name = 'Production'  AND a.name IN ('COPYWRITER', 'CONCIERGE'))
ON CONFLICT DO NOTHING;


-- =============================================================================
-- (Reprise de migrations/004_agent_jobs.sql)

CREATE TABLE IF NOT EXISTS agent_jobs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_name    TEXT NOT NULL,                       -- HUNTER | COPYWRITER …
    kind          TEXT NOT NULL,                       -- HUNT | GENERATE_SITE
    params        JSONB NOT NULL DEFAULT '{}'::jsonb,
    status        TEXT NOT NULL DEFAULT 'QUEUED',
    result        JSONB,                               -- résumé renvoyé par l'agent
    error         TEXT,
    cost_usd      NUMERIC(10, 4) NOT NULL DEFAULT 0,
    requested_by  TEXT,                                -- email de l'admin
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at    TIMESTAMPTZ,
    finished_at   TIMESTAMPTZ,

    CONSTRAINT agent_jobs_status_check CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
    CONSTRAINT agent_jobs_kind_check   CHECK (kind IN ('HUNT', 'GENERATE_SITE')) -- + OUTREACH (migration 006)
);

CREATE INDEX IF NOT EXISTS agent_jobs_created_idx ON agent_jobs (created_at DESC);
CREATE INDEX IF NOT EXISTS agent_jobs_status_idx  ON agent_jobs (status);

ALTER TABLE agent_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agent_jobs FROM anon, authenticated;


-- =============================================================================
-- (Reprise de migrations/005_agent_messages.sql)

CREATE TABLE IF NOT EXISTS agent_messages (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_key       TEXT NOT NULL,
    sender           TEXT NOT NULL,                     -- ADMIN | AGENT
    agent_name       TEXT,                              -- auteur si sender = AGENT
    author_email     TEXT,                              -- auteur si sender = ADMIN
    content          TEXT NOT NULL,
    proposal         JSONB,
    proposal_status  TEXT,                              -- PENDING | APPLIED | DISMISSED
    cost_usd         NUMERIC(10, 4) NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT agent_messages_thread_format
        CHECK (thread_key ~ '^(TEAM|GROUP:[0-9a-f-]{36}|AGENT:[A-Z][A-Z_]{1,39})$'),
    CONSTRAINT agent_messages_sender_check CHECK (sender IN ('ADMIN', 'AGENT')),
    CONSTRAINT agent_messages_content_length CHECK (char_length(content) BETWEEN 1 AND 6000),
    CONSTRAINT agent_messages_proposal_status_check
        CHECK (proposal_status IS NULL OR proposal_status IN ('PENDING', 'APPLIED', 'DISMISSED')),
    CONSTRAINT agent_messages_agent_sender
        CHECK ((sender = 'AGENT') = (agent_name IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS agent_messages_thread_idx  ON agent_messages (thread_key, created_at);
CREATE INDEX IF NOT EXISTS agent_messages_created_idx ON agent_messages (created_at);

ALTER TABLE agent_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agent_messages FROM anon, authenticated;


-- =============================================================================
-- (Reprise de migrations/006_outreach.sql)

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH'));

-- File d'approbation : recherche rapide des brouillons par commerce et par statut.
CREATE INDEX IF NOT EXISTS agent_tasks_business_action_idx
    ON agent_tasks (business_id, action_type, status);


-- =============================================================================
-- (Reprise de migrations/007_site_edits.sql)


ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE'));

CREATE TABLE IF NOT EXISTS site_config_versions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    site_config  JSONB NOT NULL,
    source       TEXT NOT NULL,                      -- COPYWRITER | EDIT | RESTORE
    note         TEXT,                               -- ex. la demande d'origine
    created_by   TEXT,                               -- email de l'admin, ou agent
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT site_config_versions_source_check CHECK (source IN ('COPYWRITER', 'EDIT', 'RESTORE')),
    CONSTRAINT site_config_versions_note_length CHECK (note IS NULL OR char_length(note) <= 2000)
);

CREATE INDEX IF NOT EXISTS site_config_versions_business_idx
    ON site_config_versions (business_id, created_at DESC);

ALTER TABLE site_config_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON site_config_versions FROM anon, authenticated;

-- Version de départ pour les sites déjà générés (une seule fois).
INSERT INTO site_config_versions (business_id, site_config, source, note, created_by)
SELECT b.id, b.site_config, 'COPYWRITER', 'Version existante avant l''historique', 'migration 007'
FROM businesses b
WHERE b.site_config IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM site_config_versions v WHERE v.business_id = b.id);


-- =============================================================================
-- (Reprise de migrations/008_today.sql)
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


-- =============================================================================
-- (Reprise de migrations/009_crm.sql)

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


-- =============================================================================
-- (Reprise de migrations/010_dnc_establishment_plan.sql)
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


-- 4. Fonctions publiques : get_public_site et record_visit sont définies plus haut (version 010).


-- =============================================================================
-- (Reprise de migrations/011_hunter_v2.sql)

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS sellability_score SMALLINT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_sellability_range;
ALTER TABLE businesses ADD CONSTRAINT businesses_sellability_range
    CHECK (sellability_score IS NULL OR sellability_score BETWEEN 0 AND 100);

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS siret_status TEXT NOT NULL DEFAULT 'VERIFIED';
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_siret_status_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_siret_status_check
    CHECK (siret_status IN ('VERIFIED', 'TO_VERIFY'));



-- =============================================================================
-- (Reprise de migrations/012_quote_requests.sql)
-- 1. Table quote_requests : RLS activée, AUCUNE policy, aucun droit pour anon / authenticated.
--    Lue et mise à jour uniquement par le backend et le serveur du QG (clé secrète).
-- 2. Fonction submit_quote_request : SEUL nouvel accès public (EXECUTE pour anon, comme record_visit).
--    - n'écrit que pour un client dont le module est actif : TRIAL, ou ACTIVE / PAST_DUE en PREMIUM,
--      ET dont la mise en page contient la section quote_request ;
--    - contrôle longueur et format de chaque champ (exception si invalide) ;
--    - plafond de 20 demandes par jour (heure de Paris) et par commerce ;
--    - ne renvoie rien : impossible de s'en servir pour savoir si un commerce existe ou est client.
--    Aucune IP, aucun cookie, aucun identifiant de visiteur n'est stocké.
-- Conservation : 12 mois (scripts/purge_prospects.py), suppression avec le commerce (ON DELETE CASCADE).
-- =============================================================================

BEGIN;

-- 1. Table ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quote_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    name         TEXT NOT NULL,
    phone        TEXT,
    email        TEXT,
    service      TEXT,
    message      TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'NEW',
    handled_at   TIMESTAMPTZ
);

ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND (service IS NULL OR char_length(service) BETWEEN 1 AND 60)
    AND char_length(message) BETWEEN 10 AND 1000
);

CREATE INDEX IF NOT EXISTS quote_requests_business_idx ON quote_requests (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quote_requests_new_idx ON quote_requests (created_at) WHERE status = 'NEW';

ALTER TABLE quote_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON quote_requests FROM anon, authenticated;


-- 2. Fonction publique --------------------------------------------------------------
CREATE OR REPLACE FUNCTION submit_quote_request(
    p_slug    TEXT,
    p_domain  TEXT,
    p_name    TEXT,
    p_phone   TEXT,
    p_email   TEXT,
    p_service TEXT,
    p_message TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id       UUID;
    v_services JSONB;
    v_today    DATE := (NOW() AT TIME ZONE 'Europe/Paris')::DATE;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_service  TEXT := nullif(btrim(p_service), '');
    v_message  TEXT := nullif(btrim(p_message), '');
BEGIN
    -- Champs : mêmes règles que la contrainte de la table, sans caractères de contrôle.
    IF v_name IS NULL OR char_length(v_name) > 80
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254 OR v_email !~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'))
       OR (v_service IS NOT NULL AND char_length(v_service) > 60)
       OR concat(v_name, v_service) ~ '[[:cntrl:]]'
       OR replace(replace(v_message, E'\n', ''), E'\r', '') ~ '[[:cntrl:]]'
    THEN
        RAISE EXCEPTION 'invalid quote request' USING ERRCODE = '22023';
    END IF;

    -- Commerce client dont le module est actif (sinon : rien, sans erreur).
    SELECT b.id, b.site_config->'quoteRequest'->'services' INTO v_id, v_services
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND (b.status = 'TRIAL' OR (b.status IN ('ACTIVE', 'PAST_DUE') AND b.plan = 'PREMIUM'))
      AND b.site_config->'sections' @> '[{"type": "quote_request"}]'::jsonb
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;

    IF v_id IS NULL THEN
        RETURN;
    END IF;

    -- Prestation : seulement une valeur de la liste réglée par le commerçant.
    IF v_service IS NOT NULL
       AND NOT (jsonb_typeof(v_services) = 'array' AND v_services @> jsonb_build_array(v_service)) THEN
        v_service := NULL;
    END IF;

    -- Plafond quotidien par commerce (verrou pour que deux envois simultanés ne le dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('quote_requests:' || v_id::TEXT, 0));
    IF (SELECT count(*) FROM public.quote_requests AS q
        WHERE q.business_id = v_id
          AND q.created_at >= (v_today::TIMESTAMP AT TIME ZONE 'Europe/Paris')) >= 20 THEN
        RETURN;
    END IF;

    INSERT INTO public.quote_requests (business_id, name, phone, email, service, message)
    VALUES (v_id, v_name, v_phone, v_email, v_service, v_message);
END;
$$;

REVOKE ALL ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;



-- =============================================================================
-- (Reprise de migrations/013_quote_requests_hardening.sql : remplace la contrainte et la fonction ci-dessus)
ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND (service IS NULL OR char_length(service) BETWEEN 1 AND 60)
    AND char_length(message) BETWEEN 10 AND 1000
);

CREATE OR REPLACE FUNCTION submit_quote_request(
    p_slug    TEXT,
    p_domain  TEXT,
    p_name    TEXT,
    p_phone   TEXT,
    p_email   TEXT,
    p_service TEXT,
    p_message TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id       UUID;
    v_services JSONB;
    v_since    TIMESTAMPTZ := ((NOW() AT TIME ZONE 'Europe/Paris')::DATE)::TIMESTAMP AT TIME ZONE 'Europe/Paris';
    v_total    INT;
    v_kept     INT;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_service  TEXT := nullif(btrim(p_service), '');
    v_message  TEXT := nullif(btrim(regexp_replace(coalesce(p_message, ''), E'\r\n?', E'\n', 'g')), '');
BEGIN
    -- Champs obligatoires et formats (exception si invalide : la route du site a déjà validé).
    IF v_name IS NULL OR char_length(v_name) > 80 OR v_name ~ '[[:cntrl:]]'
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR replace(v_message, E'\n', '') ~ '[[:cntrl:]]'
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254
           OR v_email !~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
    THEN
        RAISE EXCEPTION 'invalid quote request' USING ERRCODE = '22023';
    END IF;

    -- Commerce client dont le module est actif (sinon : rien, sans erreur).
    SELECT b.id, b.site_config->'quoteRequest'->'services' INTO v_id, v_services
    FROM public.businesses AS b
    WHERE b.site_config IS NOT NULL
      AND (b.status = 'TRIAL' OR (b.status IN ('ACTIVE', 'PAST_DUE') AND b.plan = 'PREMIUM'))
      AND b.site_config->'sections' @> '[{"type": "quote_request"}]'::jsonb
      AND (
            (p_slug IS NOT NULL AND b.slug = lower(p_slug))
         OR (p_domain IS NOT NULL AND b.custom_domain = lower(p_domain))
      )
    LIMIT 1;

    IF v_id IS NULL THEN
        RETURN;
    END IF;

    -- Prestation : seulement une valeur propre de la liste réglée par le commerçant, sinon ignorée.
    IF v_service IS NOT NULL
       AND (char_length(v_service) > 60 OR v_service ~ '[[:cntrl:]]'
            OR NOT (jsonb_typeof(v_services) = 'array' AND v_services @> jsonb_build_array(v_service))) THEN
        v_service := NULL;
    END IF;

    -- Plafonds quotidiens (verrou : deux envois simultanés ne les dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('quote_requests:' || v_id::TEXT, 0));
    SELECT count(*), count(*) FILTER (WHERE q.status <> 'SPAM') INTO v_total, v_kept
    FROM public.quote_requests AS q
    WHERE q.business_id = v_id AND q.created_at >= v_since;

    IF v_total >= 100 THEN
        RETURN;
    END IF;

    INSERT INTO public.quote_requests (business_id, name, phone, email, service, message, status)
    VALUES (v_id, v_name, v_phone, v_email, v_service, v_message,
            CASE WHEN v_kept >= 20 THEN 'SPAM' ELSE 'NEW' END);
END;
$$;

REVOKE ALL ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION submit_quote_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, service_role;



-- =============================================================================
-- (Reprise de migrations/014_site_clicks.sql)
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



-- =============================================================================
-- (Reprise de migrations/015_public_site_domain_niche.sql : remplace la définition précédente de get_public_site)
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


-- =============================================================================
-- (Reprise de migrations/017_public_site_trial_start.sql : + trial_started_at ; remplace la définition de 015)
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


-- =============================================================================
-- (Reprise de migrations/018_push_subscriptions.sql)

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    label           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_success_at TIMESTAMPTZ
);

ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_check;
ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_check CHECK (
        char_length(endpoint) <= 1000
    AND endpoint ~ '^https://'
    AND char_length(p256dh) BETWEEN 1 AND 200
    AND char_length(auth) BETWEEN 1 AND 100
    AND (label IS NULL OR char_length(label) BETWEEN 1 AND 80)
);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_subscriptions FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';



-- =============================================================================
-- (Reprise de migrations/019_opt_out.sql)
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

-- =============================================================================
-- (Reprise de migrations/020_dnc_hash.sql) Liste d'opposition hachée (HMAC-SHA256, clé dans dnc_secret).
-- =============================================================================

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


-- =============================================================================
-- Calendrier des obligations du fondateur
-- (Reprise de migrations/021_obligations.sql)
-- =============================================================================
CREATE TABLE IF NOT EXISTS obligation_settings (
    id                   BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    company_created_on   DATE,
    urssaf_periodicity   TEXT NOT NULL DEFAULT 'QUARTERLY',
    domain_renewal_on    DATE,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE obligation_settings DROP CONSTRAINT IF EXISTS obligation_settings_check;
ALTER TABLE obligation_settings ADD CONSTRAINT obligation_settings_check CHECK (
        urssaf_periodicity IN ('MONTHLY', 'QUARTERLY')
    AND (company_created_on IS NULL OR company_created_on BETWEEN DATE '2020-01-01' AND DATE '2100-01-01')
    AND (domain_renewal_on IS NULL OR domain_renewal_on BETWEEN DATE '2020-01-01' AND DATE '2100-01-01')
);
INSERT INTO obligation_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS obligation_events (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind          TEXT NOT NULL,
    period        TEXT NOT NULL,
    done_on       DATE NOT NULL,
    amount_cents  BIGINT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (kind, period)
);
ALTER TABLE obligation_events DROP CONSTRAINT IF EXISTS obligation_events_check;
ALTER TABLE obligation_events ADD CONSTRAINT obligation_events_check CHECK (
        kind ~ '^[a-z_]{1,40}$'
    AND char_length(period) BETWEEN 1 AND 20
    AND period ~ '^[0-9A-Za-z-]+$'
    AND (amount_cents IS NULL OR amount_cents BETWEEN 0 AND 100000000)
);

ALTER TABLE obligation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE obligation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON obligation_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON obligation_events FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- Budget mensuel des API
-- (Reprise de migrations/022_budget_settings.sql)
-- =============================================================================
CREATE TABLE IF NOT EXISTS budget_settings (
    id                  BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    monthly_budget_usd  NUMERIC(10, 2) NOT NULL DEFAULT 15,
    block_at_limit      BOOLEAN NOT NULL DEFAULT TRUE,
    last_alert_month    TEXT,
    last_alert_percent  INTEGER,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE budget_settings DROP CONSTRAINT IF EXISTS budget_settings_check;
ALTER TABLE budget_settings ADD CONSTRAINT budget_settings_check CHECK (
        monthly_budget_usd > 0 AND monthly_budget_usd <= 1000
    AND (last_alert_month IS NULL OR last_alert_month ~ '^[0-9]{4}-[0-9]{2}$')
    AND (last_alert_percent IS NULL OR last_alert_percent IN (50, 80, 100))
);
INSERT INTO budget_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE budget_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_settings FROM PUBLIC, anon, authenticated;


-- ============================================================================
-- Migration 023 : délais promis aux clients (CGV art. 2 et 10.2, annexe RGPD art. 28 points 9 et 10).
-- ============================================================================
CREATE TABLE IF NOT EXISTS commitments (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id          UUID REFERENCES businesses (id) ON DELETE CASCADE,
    kind                 TEXT NOT NULL,
    received_at          TIMESTAMPTZ NOT NULL,
    due_at               TIMESTAMPTZ NOT NULL,
    note                 TEXT,
    message_id           UUID REFERENCES messages (id) ON DELETE SET NULL,
    done_at              TIMESTAMPTZ,
    warned_at            TIMESTAMPTZ,
    overdue_notified_at  TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE commitments DROP CONSTRAINT IF EXISTS commitments_check;
ALTER TABLE commitments ADD CONSTRAINT commitments_check CHECK (
        kind IN ('MODIFICATION', 'CONTENT_REMOVAL', 'RIGHTS_REQUEST', 'DATA_BREACH')
    AND (business_id IS NOT NULL OR kind IN ('DATA_BREACH', 'RIGHTS_REQUEST'))  -- migration 032
    AND due_at > received_at
    AND (note IS NULL OR char_length(note) BETWEEN 1 AND 500)
    AND (done_at IS NULL OR done_at >= received_at)
);
CREATE INDEX IF NOT EXISTS commitments_open_due_idx ON commitments (due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS commitments_business_idx ON commitments (business_id, received_at DESC);

ALTER TABLE commitments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON commitments FROM PUBLIC, anon, authenticated;

-- (Reprise de migrations/024_domain_redirect.sql : confirmation du branchement + domain_redirect dans get_public_site)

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



-- (Reprise de migrations/025_monthly_reports.sql : suivi des bilans mensuels envoyés)

CREATE TABLE IF NOT EXISTS monthly_reports (
    business_id  UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    month        TEXT NOT NULL,
    sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_id, month)
);
ALTER TABLE monthly_reports DROP CONSTRAINT IF EXISTS monthly_reports_month_check;
ALTER TABLE monthly_reports ADD CONSTRAINT monthly_reports_month_check
    CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

ALTER TABLE monthly_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON monthly_reports FROM PUBLIC, anon, authenticated;


-- (Reprise de migrations/026_call_summary.sql : type de mission CALL_SUMMARY, notes jamais conservées)

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE', 'CALL_SUMMARY'));

-- (Reprise de migrations/027_sandbox.sql : type de mission SANDBOX, consigne d'essai jamais conservée)

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE', 'CALL_SUMMARY', 'SANDBOX'));

-- (Reprise de migrations/028_referral_requests.sql : demandes de parrainage marquées envoyées, une par client)

CREATE TABLE IF NOT EXISTS referral_requests (
    business_id  UUID PRIMARY KEY REFERENCES businesses (id) ON DELETE CASCADE,
    sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE referral_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON referral_requests FROM PUBLIC, anon, authenticated;

-- Migration 029 : lien de gestion du commerçant
CREATE TABLE IF NOT EXISTS merchant_links (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id   UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ NOT NULL,
    revoked_at    TIMESTAMPTZ,
    last_used_at  TIMESTAMPTZ,
    created_by    TEXT,
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS merchant_links_business_idx ON merchant_links (business_id, created_at DESC);

ALTER TABLE merchant_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON merchant_links FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- (Reprise de migrations/030_autopilot.sql : Autopilote, pipeline planifié ; journal = agent_jobs.requested_by = 'autopilote')

CREATE TABLE IF NOT EXISTS autopilot_settings (
    id              BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    run_hour        SMALLINT NOT NULL DEFAULT 7 CHECK (run_hour BETWEEN 6 AND 17),
    daily_cap_usd   NUMERIC(6, 2) NOT NULL DEFAULT 0.50 CHECK (daily_cap_usd > 0 AND daily_cap_usd <= 5),
    outreach_limit  SMALLINT NOT NULL DEFAULT 5 CHECK (outreach_limit BETWEEN 0 AND 20),
    last_run_on     DATE,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO autopilot_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS autopilot_targets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    niche       TEXT NOT NULL CHECK (char_length(niche) BETWEEN 2 AND 40),
    city        TEXT NOT NULL CHECK (char_length(city) BETWEEN 2 AND 60),
    max_places  SMALLINT NOT NULL DEFAULT 10 CHECK (max_places BETWEEN 1 AND 20),
    generate    BOOLEAN NOT NULL DEFAULT TRUE,
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    last_run_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS autopilot_targets_unique_idx ON autopilot_targets (lower(niche), lower(city));

ALTER TABLE autopilot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE autopilot_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON autopilot_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON autopilot_targets FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- (Reprise de migrations/031_quote_email.sql : e-mail au commerçant à chaque demande de devis ; RLS inchangée)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS quote_notify_email TEXT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_quote_notify_email_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_quote_notify_email_check CHECK (
    quote_notify_email IS NULL
    OR (char_length(quote_notify_email) <= 254 AND quote_notify_email ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$')
);

ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS notify_attempts SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE quote_requests DROP CONSTRAINT IF EXISTS quote_requests_notify_attempts_check;
ALTER TABLE quote_requests ADD CONSTRAINT quote_requests_notify_attempts_check CHECK (notify_attempts BETWEEN 0 AND 100);

-- File d'envoi : demandes pas encore notifiées.
CREATE INDEX IF NOT EXISTS quote_requests_to_notify_idx ON quote_requests (created_at) WHERE notified_at IS NULL;

-- =============================================================================
-- (Reprise de migrations/032_keep_rights_requests.sql : une demande de droits survit à la suppression du commerce ;
-- contrainte commitments_check reprise plus haut)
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

-- =============================================================================
-- (Reprise de migrations/033_contact_requests.sql : formulaire de contact de la page d'accueil ;
-- seul nouvel accès public : submit_contact_request, plafond de 30 messages par jour)
-- 1. Table ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contact_requests (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    name           TEXT NOT NULL,
    business_name  TEXT,
    phone          TEXT,
    email          TEXT,
    message        TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'NEW',
    handled_at     TIMESTAMPTZ
);

ALTER TABLE contact_requests DROP CONSTRAINT IF EXISTS contact_requests_check;
ALTER TABLE contact_requests ADD CONSTRAINT contact_requests_check CHECK (
        status IN ('NEW', 'HANDLED', 'SPAM')
    AND char_length(name) BETWEEN 1 AND 80
    AND (business_name IS NULL OR char_length(business_name) BETWEEN 1 AND 80)
    AND (phone IS NULL OR phone ~ '^\+?[0-9 .()-]{6,20}$')
    AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
    AND (phone IS NOT NULL OR email IS NOT NULL)
    AND char_length(message) BETWEEN 10 AND 1000
    AND concat(name, business_name) !~ '[[:cntrl:]]'
);

CREATE INDEX IF NOT EXISTS contact_requests_created_idx ON contact_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS contact_requests_new_idx ON contact_requests (created_at) WHERE status = 'NEW';

ALTER TABLE contact_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON contact_requests FROM anon, authenticated;


-- 2. Fonction publique --------------------------------------------------------------
CREATE OR REPLACE FUNCTION submit_contact_request(
    p_name     TEXT,
    p_business TEXT,
    p_phone    TEXT,
    p_email    TEXT,
    p_message  TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_today    DATE := (NOW() AT TIME ZONE 'Europe/Paris')::DATE;
    v_name     TEXT := nullif(btrim(p_name), '');
    v_business TEXT := nullif(btrim(p_business), '');
    v_phone    TEXT := nullif(btrim(p_phone), '');
    v_email    TEXT := nullif(lower(btrim(p_email)), '');
    v_message  TEXT := nullif(btrim(p_message), '');
BEGIN
    -- Champs : mêmes règles que la contrainte de la table, sans caractères de contrôle.
    IF v_name IS NULL OR char_length(v_name) > 80
       OR (v_business IS NOT NULL AND char_length(v_business) > 80)
       OR v_message IS NULL OR char_length(v_message) NOT BETWEEN 10 AND 1000
       OR (v_phone IS NULL AND v_email IS NULL)
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 .()-]{6,20}$')
       OR (v_email IS NOT NULL AND (char_length(v_email) > 254
           OR v_email !~ '^[^@\s<>[:cntrl:]]+@[^@\s<>[:cntrl:]]+\.[^@\s<>[:cntrl:]]+$'))
       OR concat(v_name, v_business) ~ '[[:cntrl:]]'
       OR replace(replace(v_message, E'\n', ''), E'\r', '') ~ '[[:cntrl:]]'
    THEN
        RAISE EXCEPTION 'invalid contact request' USING ERRCODE = '22023';
    END IF;

    -- Plafond quotidien global (verrou pour que deux envois simultanés ne le dépassent pas).
    PERFORM pg_advisory_xact_lock(hashtextextended('contact_requests', 0));
    IF (SELECT count(*) FROM public.contact_requests AS c
        WHERE c.created_at >= (v_today::TIMESTAMP AT TIME ZONE 'Europe/Paris')) >= 30 THEN
        RAISE EXCEPTION 'contact quota' USING ERRCODE = '53400';
    END IF;

    INSERT INTO public.contact_requests (name, business_name, phone, email, message)
    VALUES (v_name, v_business, v_phone, v_email, v_message);
END;
$$;

REVOKE ALL ON FUNCTION submit_contact_request(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_contact_request(TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, service_role;

-- =============================================================================
-- (Reprise de migrations/034_lead_source.sql : provenance d'un commerce HUNTER | MANUAL | INBOUND,
-- message de contact d'origine ; types de jobs ADD_BUSINESS et PLACE_SEARCH)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS lead_source TEXT NOT NULL DEFAULT 'HUNTER';
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_lead_source_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_lead_source_check
    CHECK (lead_source IN ('HUNTER', 'MANUAL', 'INBOUND'));

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS contact_request_id UUID;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_contact_request_id_fkey;
ALTER TABLE businesses ADD CONSTRAINT businesses_contact_request_id_fkey
    FOREIGN KEY (contact_request_id) REFERENCES contact_requests(id) ON DELETE SET NULL;

ALTER TABLE agent_jobs DROP CONSTRAINT IF EXISTS agent_jobs_kind_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_kind_check
    CHECK (kind IN ('HUNT', 'GENERATE_SITE', 'OUTREACH', 'EDIT_SITE', 'CALL_SUMMARY', 'SANDBOX',
                    'ADD_BUSINESS', 'PLACE_SEARCH'));
