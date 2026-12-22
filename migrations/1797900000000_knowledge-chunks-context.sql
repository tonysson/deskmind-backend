-- Up Migration

-- 5.7e : contextual retrieval. Le contexte écrit par le LLM pour chaque chunk (null = pas de contexte),
-- et l'empreinte de ce qui l'a produit (version du prompt + document + chunk) : tant qu'elle ne change pas,
-- on réutilise le contexte au lieu de repayer le LLM (une publication, un réessai de la file…).
ALTER TABLE knowledge_chunks ADD COLUMN context text;
ALTER TABLE knowledge_chunks ADD COLUMN context_hash text;

-- Le plein texte doit AUSSI voir le contexte (« contextual BM25 »). Une colonne calculée ne se modifie pas
-- simplement : on la supprime (avec son index), puis on la recrée. PostgreSQL recalcule toutes les lignes.
-- Poids A : titre + section (inchangé) ; poids B : le contexte et le texte.
DROP INDEX knowledge_chunks_search_vector_idx;
ALTER TABLE knowledge_chunks DROP COLUMN search_vector;
ALTER TABLE knowledge_chunks ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('french_unaccent', title || ' ' || section), 'A') ||
  setweight(to_tsvector('french_unaccent', coalesce(context, '') || ' ' || text), 'B')
) STORED;
CREATE INDEX knowledge_chunks_search_vector_idx ON knowledge_chunks USING gin (search_vector);

-- Down Migration

DROP INDEX knowledge_chunks_search_vector_idx;
ALTER TABLE knowledge_chunks DROP COLUMN search_vector;
ALTER TABLE knowledge_chunks ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('french_unaccent', title || ' ' || section), 'A') ||
  setweight(to_tsvector('french_unaccent', text), 'B')
) STORED;
CREATE INDEX knowledge_chunks_search_vector_idx ON knowledge_chunks USING gin (search_vector);
ALTER TABLE knowledge_chunks DROP COLUMN context_hash;
ALTER TABLE knowledge_chunks DROP COLUMN context;