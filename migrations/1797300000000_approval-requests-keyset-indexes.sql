-- Up Migration

-- 5.2d-2 : la pagination par curseur lit « après (date, id) ». L'index doit contenir l'id, et suivre l'ordre de chaque liste.

-- La file d'attente : (statut, plus anciennes d'abord). Remplace l'index de la 3.6, qui n'avait pas l'id.
DROP INDEX approval_requests_queue_idx;
CREATE INDEX approval_requests_queue_idx ON approval_requests (tenant_id, status, requested_at, id);

-- L'historique (approuvées / refusées) : les dernières décisions d'abord.
CREATE INDEX approval_requests_history_idx ON approval_requests (tenant_id, status, decided_at DESC, id DESC);

-- L'encart d'un ticket : ses demandes, les plus récentes d'abord.
CREATE INDEX approval_requests_ticket_idx ON approval_requests (tenant_id, ticket_id, requested_at DESC, id DESC);

-- Down Migration

DROP INDEX approval_requests_ticket_idx;
DROP INDEX approval_requests_history_idx;
DROP INDEX approval_requests_queue_idx;
CREATE INDEX approval_requests_queue_idx ON approval_requests (tenant_id, status, requested_at);