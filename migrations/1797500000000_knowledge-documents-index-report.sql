-- Up Migration

-- 5.4b-2 : le rapport de la DERNIÈRE indexation d'un document (chunks ajoutés / mis à jour / inchangés / supprimés,
-- tokens, coût, durée), écrit par le worker. Avant, ces chiffres n'allaient que dans les logs.
ALTER TABLE knowledge_documents ADD COLUMN index_report jsonb;

-- Et le CUMUL depuis l'import : chaque passage du worker (import, publication, réimport) s'ajoute.
-- numeric pour le coût : des fractions de centime additionnées des milliers de fois, sans erreur d'arrondi.
ALTER TABLE knowledge_documents
  ADD COLUMN embedding_tokens_total bigint NOT NULL DEFAULT 0,
  ADD COLUMN embedding_cost_usd_total numeric(14, 8) NOT NULL DEFAULT 0;

-- Down Migration

ALTER TABLE knowledge_documents DROP COLUMN embedding_cost_usd_total, DROP COLUMN embedding_tokens_total, DROP COLUMN index_report;