-- =============================================================================
-- Migration 034 — Provenance d'un commerce (ajout manuel depuis le QG).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- businesses.lead_source :
--   HUNTER  : trouvé par le Hunter (recherche Google Maps) — valeur des fiches existantes ;
--   MANUAL  : ajouté par le fondateur depuis le QG (fiche Google choisie par lui) ;
--   INBOUND : le commerçant a contacté l'agence (formulaire de vitrino.test ou autre) : le SMS
--             l'indique comme source du numéro, et la liste d'opposition ne bloque pas la création
--             de la fiche (c'est lui qui demande), elle bloque toujours la prospection à froid.
-- agent_jobs.kind : + ADD_BUSINESS (ajout d'un commerce) et PLACE_SEARCH (recherche d'une fiche Google, coût Apify).
-- contact_request_id : message de contact d'origine (INBOUND), s'il existe ; NULL si le message est purgé.
-- RLS inchangée : aucune policy, aucun droit pour anon / authenticated.
-- =============================================================================

BEGIN;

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

COMMIT;
