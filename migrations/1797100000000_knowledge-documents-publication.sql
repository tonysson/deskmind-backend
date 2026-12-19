-- Up Migration

-- 5.1d-2 : d'où vient un document, et qui l'a rendu fiable.
--   origin = 'repository' : versionné dans Git, importé par `npm run kb:import` (relu en revue de code)
--   origin = 'upload'     : déposé par un admin depuis l'écran d'import → NON fiable tant qu'un AUTRE admin
--                           ne l'a pas publié (principe des 4 yeux, décidé le 2026-12-17)
-- Les lignes existantes viennent toutes de kb:import : défaut 'repository', puis on retire le défaut.
ALTER TABLE knowledge_documents
  ADD COLUMN origin text NOT NULL DEFAULT 'repository' CHECK (origin IN ('repository', 'upload')),
  ADD COLUMN published_by text,
  ADD COLUMN published_at timestamptz;
ALTER TABLE knowledge_documents ALTER COLUMN origin DROP DEFAULT;

-- Cohérence : « publié » = qui ET quand, et seul un document importé par le web se publie.
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_publication_consistent CHECK (
  (published_by IS NULL) = (published_at IS NULL)
  AND (origin = 'upload' OR published_by IS NULL)
);

-- Les 4 yeux, AUSSI dans la base : même si le code avait un bug, celui qui importe ne peut pas publier.
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_four_eyes CHECK (
  published_by IS NULL OR published_by <> uploaded_by
);

-- Down Migration

ALTER TABLE knowledge_documents
  DROP CONSTRAINT knowledge_documents_four_eyes,
  DROP CONSTRAINT knowledge_documents_publication_consistent,
  DROP COLUMN published_at,
  DROP COLUMN published_by,
  DROP COLUMN origin;