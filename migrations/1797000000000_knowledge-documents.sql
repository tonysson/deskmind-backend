-- Up Migration

-- 5.1b : le DOCUMENT devient une ligne en base, avec son propre statut.
-- Jusqu'ici, la source de vérité était le dossier data/kb sur le disque : impossible avec un import par le web
-- (plusieurs serveurs, pas de disque partagé). Désormais : documents = la SOURCE, chunks = un DÉRIVÉ recalculable.
CREATE TABLE knowledge_documents (
  id            text PRIMARY KEY,                 -- "factura/plans-et-tarifs" (l'id de l'en-tête du document)
  tenant_id     text NOT NULL,                    -- isolation multi-tenant, comme partout
  filename      text NOT NULL,                    -- le nom du fichier importé, pour l'afficher
  content_type  text NOT NULL CHECK (content_type IN ('text/markdown')), -- 'application/pdf' arrivera en 5.3
  content       bytea NOT NULL,                   -- les OCTETS du fichier : marche pour le Markdown ET les PDF
  content_hash  text NOT NULL,                    -- sha256 des octets : « ce fichier a-t-il changé ? »
  status        text NOT NULL CHECK (status IN ('queued', 'processing', 'indexed', 'failed')),
  error         text,                             -- le message lisible quand status = 'failed'
  chunk_count   integer,                          -- combien de chunks à la dernière indexation réussie
  uploaded_by   text NOT NULL,                    -- qui a importé (userId du jeton, ou "kb:import")
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  indexed_at    timestamptz,
  -- Un id appartient à UN tenant : "factura/…" ne peut pas être importé par stocky.
  CONSTRAINT knowledge_documents_id_in_tenant CHECK (id LIKE tenant_id || '/%')
);

-- L'écran d'admin (5.2) : « les documents de mon tenant, les plus récents d'abord ».
CREATE INDEX knowledge_documents_tenant_idx ON knowledge_documents (tenant_id, updated_at DESC);

-- Les chunks actuels ont été faits depuis le disque, sans document en base : on les retire.
-- Ce n'est pas une perte : un chunk est un DÉRIVÉ. `npm run kb:import` les recalcule (~12 000 tokens, < 0,001 $).
DELETE FROM knowledge_chunks;

-- Un chunk appartient à un document. Supprimer le document supprime ses chunks (ON DELETE CASCADE) :
-- jamais de chunk « orphelin » qui continuerait à sortir dans les réponses.
ALTER TABLE knowledge_chunks
  ADD CONSTRAINT knowledge_chunks_document_fk
  FOREIGN KEY (document_id) REFERENCES knowledge_documents (id) ON DELETE CASCADE;

-- Les requêtes de l'indexeur par document : « les chunks du document X ».
CREATE INDEX knowledge_chunks_document_idx ON knowledge_chunks (document_id);

-- Down Migration

DROP INDEX knowledge_chunks_document_idx;
ALTER TABLE knowledge_chunks DROP CONSTRAINT knowledge_chunks_document_fk;
DROP TABLE knowledge_documents;