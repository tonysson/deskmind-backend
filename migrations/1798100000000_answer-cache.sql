-- Up Migration

-- 5.8b : les réponses de /ask gardées pour être resservies. La clé (5.8a) contient tout ce qui peut changer la réponse :
-- une réponse périmée n'est pas « à effacer », elle devient introuvable.
CREATE TABLE answer_cache (
  key        text PRIMARY KEY,                   -- empreinte SHA-256 : la question n'est pas lisible ici
  tenant_id  text NOT NULL,                      -- pour regarder ou vider le cache d'UN tenant ; la sécurité est dans la clé
  answer     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX answer_cache_expires_at_idx ON answer_cache (expires_at); -- le ménage

-- Down Migration

DROP TABLE answer_cache;