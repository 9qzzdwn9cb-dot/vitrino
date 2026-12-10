-- =============================================================================
-- Migration 005 — Discussions avec les agents (vue « Équipe d'agents »)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
--
-- thread_key identifie le fil : 'TEAM' (toute l'équipe), 'GROUP:<uuid>' ou 'AGENT:<NOM>'.
-- Une réponse d'agent peut contenir une PROPOSITION (consigne ou mission) qui
-- n'est jamais exécutée sans clic de l'admin (proposal_status).
-- =============================================================================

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
