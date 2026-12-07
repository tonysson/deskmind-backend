-- Up Migration

-- Trou trouvé en test de bout en bout : l'index n'empêchait les doublons que parmi les demandes EN ATTENTE.
-- Une fois la 1re demande approuvée, l'assistant pouvait en créer une 2e pour la même facture → double remboursement.
-- Règle corrigée : au plus UNE demande « active » (en attente OU approuvée) par facture et motif.
-- Après un REFUS, on peut toujours redemander (avec de nouveaux éléments).
DROP INDEX approval_requests_one_pending_idx;
CREATE UNIQUE INDEX approval_requests_one_active_idx
  ON approval_requests (tenant_id, invoice_id, reason)
  WHERE status IN ('pending', 'approved');

-- Down Migration

DROP INDEX approval_requests_one_active_idx;
CREATE UNIQUE INDEX approval_requests_one_pending_idx
  ON approval_requests (tenant_id, invoice_id, reason)
  WHERE status = 'pending';