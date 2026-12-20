-- Up Migration

-- 5.3c : les PDF entrent dans la base de connaissances.
-- Un Markdown porte ses métadonnées dans son en-tête (frontmatter). Un PDF n'en a pas : on les range
-- dans une colonne à part, au même format que l'en-tête (id, tenant, title, audience…).
ALTER TABLE knowledge_documents DROP CONSTRAINT knowledge_documents_content_type_check;
ALTER TABLE knowledge_documents
  ADD CONSTRAINT knowledge_documents_content_type_check CHECK (content_type IN ('text/markdown', 'application/pdf')),
  ADD COLUMN metadata jsonb;

-- Cohérence : un PDF a TOUJOURS ses métadonnées à côté ; un Markdown JAMAIS (elles sont dans son en-tête,
-- deux sources de vérité finiraient par se contredire).
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_metadata_consistent
  CHECK ((content_type = 'application/pdf') = (metadata IS NOT NULL));

-- Down Migration

ALTER TABLE knowledge_documents DROP CONSTRAINT knowledge_documents_metadata_consistent;
ALTER TABLE knowledge_documents DROP COLUMN metadata;
ALTER TABLE knowledge_documents DROP CONSTRAINT knowledge_documents_content_type_check;
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_content_type_check CHECK (content_type IN ('text/markdown'));