-- Up Migration

-- 5.5c : un 5e état, « rejected » (Refusé). Différent de « failed » :
--   failed   = l'indexation n'a pas pu se faire (fichier illisible, panne, clé refusée) ;
--   rejected = le document a été LU et le garde-fou d'import a dit non (données personnelles, CV, injection).
ALTER TABLE knowledge_documents DROP CONSTRAINT knowledge_documents_status_check;
ALTER TABLE knowledge_documents
  ADD CONSTRAINT knowledge_documents_status_check CHECK (status IN ('queued', 'processing', 'indexed', 'failed', 'rejected'));

-- Le détail du refus, pour l'écran d'admin : l'étape qui a dit non, et ses raisons.
-- jsonb : la forme dépend de l'étape (données repérées par type, ou verdict du LLM). Jamais une valeur en clair.
ALTER TABLE knowledge_documents ADD COLUMN rejection jsonb;

-- Down Migration

ALTER TABLE knowledge_documents DROP COLUMN rejection;
UPDATE knowledge_documents SET status = 'failed' WHERE status = 'rejected';
ALTER TABLE knowledge_documents DROP CONSTRAINT knowledge_documents_status_check;
ALTER TABLE knowledge_documents
  ADD CONSTRAINT knowledge_documents_status_check CHECK (status IN ('queued', 'processing', 'indexed', 'failed'));