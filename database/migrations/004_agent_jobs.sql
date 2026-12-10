-- =============================================================================
-- Migration 004 — Missions lancées depuis le dashboard (exécution en arrière-plan)
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent).
-- =============================================================================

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
    CONSTRAINT agent_jobs_kind_check   CHECK (kind IN ('HUNT', 'GENERATE_SITE'))
);

CREATE INDEX IF NOT EXISTS agent_jobs_created_idx ON agent_jobs (created_at DESC);
CREATE INDEX IF NOT EXISTS agent_jobs_status_idx  ON agent_jobs (status);

ALTER TABLE agent_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agent_jobs FROM anon, authenticated;
