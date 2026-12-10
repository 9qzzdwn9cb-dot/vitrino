-- =============================================================================
-- Migration 002 — Équipe d'agents pilotable + données brutes des commerces
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- Le contenu est aussi reporté dans database/schema.sql (source de vérité).
-- =============================================================================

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
