-- Up Migration
-- 5.2d : la liste paginée trie par (updated_at DESC, id DESC) et repart « après (date, id) ».
-- L'index doit avoir EXACTEMENT ces colonnes, dans cet ordre : Postgres lit alors 25 lignes, pas toute la table.
DROP INDEX IF EXISTS knowledge_documents_tenant_idx;
CREATE INDEX knowledge_documents_tenant_page_idx ON knowledge_documents (tenant_id, updated_at DESC, id DESC);

-- Down Migration
DROP INDEX IF EXISTS knowledge_documents_tenant_page_idx;
CREATE INDEX knowledge_documents_tenant_idx ON knowledge_documents (tenant_id, updated_at DESC);