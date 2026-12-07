-- Up Migration

-- Une demande de validation humaine. L'agent IA la CRÉE ; seul un humain autorisé la tranche.
CREATE TABLE approval_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         text NOT NULL,                     -- isolation multi-tenant, comme partout
  ticket_id         text NOT NULL,
  customer_id       text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('refund')),
  invoice_id        text NOT NULL,
  reason            text NOT NULL,                     -- double_charge | wrong_price | annual_prorata
  -- Le calcul de refund-policy, FIGÉ au moment de la demande : le valideur voit ce qui a été calculé.
  amount_ht_cents   integer NOT NULL CHECK (amount_ht_cents > 0),
  vat_cents         integer NOT NULL CHECK (vat_cents >= 0),
  amount_ttc_cents  integer NOT NULL CHECK (amount_ttc_cents > 0),
  rule              text NOT NULL,                     -- « CGV 7.3 »
  explanation       text NOT NULL,
  required_level    text NOT NULL CHECK (required_level IN ('agent', 'team_lead', 'head_of_support')),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by      text NOT NULL,                     -- l'agent humain qui a lancé l'assistant (vient du jeton)
  requested_at      timestamptz NOT NULL DEFAULT now(),
  decided_by        text,
  decided_at        timestamptz,
  decision_note     text,
  -- Cohérence : une demande en attente n'a pas de décision ; une demande tranchée en a une.
  CONSTRAINT approval_requests_decision_consistent CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
  )
);

-- La file d'attente d'un valideur : « les demandes en attente de mon tenant, les plus anciennes d'abord ».
CREATE INDEX approval_requests_queue_idx ON approval_requests (tenant_id, status, requested_at);

-- Idempotence : relancer l'assistant ne crée pas une 2e demande pour le même remboursement.
-- Index UNIQUE PARTIEL : la règle ne vaut que pour les demandes en attente (après un refus, on peut redemander).
CREATE UNIQUE INDEX approval_requests_one_pending_idx
  ON approval_requests (tenant_id, invoice_id, reason)
  WHERE status = 'pending';

-- Down Migration

DROP TABLE approval_requests;