-- =============================================================================
-- Migration 023 — Délais promis aux clients (CGV et annexe RGPD art. 28).
-- À exécuter une fois dans le SQL Editor de Supabase (idempotent, en une transaction).
--
-- commitments : une ligne par demande à traiter dans un délai contractuel.
--   kind         : MODIFICATION (72 h, CGV art. 2), CONTENT_REMOVAL (48 h, CGV 10.2),
--                  RIGHTS_REQUEST (2 jours ouvrés, annexe point 9), DATA_BREACH (48 h, annexe point 10).
--   business_id  : commerce concerné ; NULL seulement pour une violation de données (peut en toucher plusieurs).
--   received_at  : réception de la demande (ou prise de connaissance de la violation), saisie par le fondateur.
--   due_at       : échéance CALCULÉE PAR LE CODE (backend/core/commitments.py), jamais saisie.
--   message_id   : message entrant à l'origine de la demande (facultatif).
--   warned_at / overdue_notified_at : marqueurs d'alerte push (24 h avant, puis à l'échéance), une seule fois chacun.
-- RLS activée, AUCUNE policy, aucun droit pour anon / authenticated : lue par le QG (clé secrète, serveur),
-- écrite par le backend seul.
-- =============================================================================

BEGIN;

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
    AND (business_id IS NOT NULL OR kind = 'DATA_BREACH')
    AND due_at > received_at
    AND (note IS NULL OR char_length(note) BETWEEN 1 AND 500)
    AND (done_at IS NULL OR done_at >= received_at)
);
CREATE INDEX IF NOT EXISTS commitments_open_due_idx ON commitments (due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS commitments_business_idx ON commitments (business_id, received_at DESC);

ALTER TABLE commitments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON commitments FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
