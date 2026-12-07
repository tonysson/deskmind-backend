-- Up Migration

-- unaccent : un dictionnaire qui enlève les accents (« prélevé » → « preleve »).
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Une configuration de recherche « français sans accents » :
-- on enlève d'abord les accents (unaccent), puis on réduit chaque mot à sa racine (french_stem).
-- Ainsi « prélevé », « prélèvement » et « preleve » donnent tous la racine « prelev ».
CREATE TEXT SEARCH CONFIGURATION french_unaccent (COPY = french);
ALTER TEXT SEARCH CONFIGURATION french_unaccent
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, french_stem;

-- Une colonne CALCULÉE par PostgreSQL : à chaque INSERT ou UPDATE, il recalcule seul le tsvector.
-- Poids A pour le titre et la section (plus importants), poids B pour le texte.
ALTER TABLE knowledge_chunks ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('french_unaccent', title || ' ' || section), 'A') ||
  setweight(to_tsvector('french_unaccent', text), 'B')
) STORED;

-- Index GIN : un index « inversé » (racine → liste des chunks qui la contiennent), comme l'index d'un livre.
CREATE INDEX knowledge_chunks_search_vector_idx ON knowledge_chunks USING gin (search_vector);

-- Down Migration

DROP INDEX knowledge_chunks_search_vector_idx;
ALTER TABLE knowledge_chunks DROP COLUMN search_vector;
DROP TEXT SEARCH CONFIGURATION french_unaccent;
DROP EXTENSION unaccent;