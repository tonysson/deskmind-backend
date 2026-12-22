-- Up Migration

-- 5.8a : la VERSION de ce que l'assistant peut lire, une par tenant. Elle entre dans la clé du cache des réponses :
-- quand la documentation change, la clé change, donc les anciennes réponses ne sont plus jamais trouvées.
CREATE TABLE knowledge_versions (
  tenant_id  text PRIMARY KEY,
  version    bigint NOT NULL,                    -- +1 à chaque changement ; sa valeur exacte n'a pas de sens
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Pourquoi un TRIGGER et pas du code Node ? Les chunks changent par 4 chemins (indexation, publication, refus,
-- suppression d'un document par ON DELETE CASCADE), et le dernier ne passe par aucun code Node.
-- Un seul oubli = l'ancien prix servi pendant des jours. La base, elle, voit passer TOUS les changements.
--
-- On ne compte que les chunks 'trusted' : un import pas encore publié n'est pas lisible par l'assistant,
-- il ne peut donc changer aucune réponse. Inutile de vider le cache pour lui.
CREATE FUNCTION bump_knowledge_version_new() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO knowledge_versions (tenant_id, version)
  SELECT DISTINCT tenant_id, 1 FROM new_rows WHERE trust = 'trusted' ORDER BY tenant_id
  ON CONFLICT (tenant_id) DO UPDATE SET version = knowledge_versions.version + 1, updated_at = now();
  RETURN NULL;
END $$;

CREATE FUNCTION bump_knowledge_version_old() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO knowledge_versions (tenant_id, version)
  SELECT DISTINCT tenant_id, 1 FROM old_rows WHERE trust = 'trusted' ORDER BY tenant_id
  ON CONFLICT (tenant_id) DO UPDATE SET version = knowledge_versions.version + 1, updated_at = now();
  RETURN NULL;
END $$;

-- FOR EACH STATEMENT : une fois par requête SQL, pas une fois par chunk (un document de 200 chunks = +1, pas +200).
-- Une modification déclenche les DEUX fonctions : l'ancienne ligne était lisible, OU la nouvelle l'est.
CREATE TRIGGER knowledge_chunks_version_insert AFTER INSERT ON knowledge_chunks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_knowledge_version_new();
CREATE TRIGGER knowledge_chunks_version_update_new AFTER UPDATE ON knowledge_chunks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_knowledge_version_new();
CREATE TRIGGER knowledge_chunks_version_update_old AFTER UPDATE ON knowledge_chunks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_knowledge_version_old();
CREATE TRIGGER knowledge_chunks_version_delete AFTER DELETE ON knowledge_chunks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_knowledge_version_old();

-- Down Migration

DROP TRIGGER knowledge_chunks_version_delete ON knowledge_chunks;
DROP TRIGGER knowledge_chunks_version_update_old ON knowledge_chunks;
DROP TRIGGER knowledge_chunks_version_update_new ON knowledge_chunks;
DROP TRIGGER knowledge_chunks_version_insert ON knowledge_chunks;
DROP FUNCTION bump_knowledge_version_old();
DROP FUNCTION bump_knowledge_version_new();
DROP TABLE knowledge_versions;