-- Up Migration

-- pgvector : ajoute le type `vector` et les opérateurs de distance (<=> = distance cosinus).
CREATE EXTENSION IF NOT EXISTS vector;

-- Un chunk de la base de connaissances ET son vecteur, calculé une seule fois.
CREATE TABLE knowledge_chunks (
  id              text PRIMARY KEY,                -- "factura/plans-et-tarifs#2"
  document_id     text NOT NULL,                   -- "factura/plans-et-tarifs" : cité dans les réponses
  tenant_id       text NOT NULL,                   -- isolation multi-tenant
  audience        text NOT NULL CHECK (audience IN ('public', 'internal')),
  title           text NOT NULL,
  section         text NOT NULL,
  text            text NOT NULL,
  content_hash    text NOT NULL,                   -- empreinte du texte indexé : savoir s'il a changé
  embedding_model text NOT NULL,                   -- quel modèle a produit le vecteur
  embedding       vector(1536) NOT NULL,           -- text-embedding-3-small : 1 536 dimensions
  indexed_at      timestamptz NOT NULL DEFAULT now()
);

-- Le filtre de sécurité de CHAQUE recherche : WHERE tenant_id = … AND audience = ANY(…).
CREATE INDEX knowledge_chunks_tenant_audience_idx ON knowledge_chunks (tenant_id, audience);

-- Down Migration

DROP TABLE knowledge_chunks;