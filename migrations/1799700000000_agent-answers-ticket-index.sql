-- Up Migration

-- 9.5b-5 : chaque ouverture d'un ticket demande sa dernière réponse. Avec cet index, la base la trouve sans lire toute la table.
CREATE INDEX agent_answers_ticket_idx ON agent_answers (ticket_id, created_at DESC);

-- Down Migration

DROP INDEX agent_answers_ticket_idx;