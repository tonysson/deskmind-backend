-- Up Migration

-- 5.5d : la lecture complète du document par le LLM, en mode SIGNALEMENT (elle ne refuse jamais).
-- Les chunks qui parlent d'une personne identifiable, avec une raison, à vérifier par l'admin avant de publier.
-- Sur le DOCUMENT (pas sur les chunks) : c'est le résultat d'une relecture de cette version du fichier,
-- effacé quand un nouveau fichier arrive. NULL = pas relu (document du dépôt Git, ou pas encore traité).
ALTER TABLE knowledge_documents ADD COLUMN review jsonb;

-- Down Migration

ALTER TABLE knowledge_documents DROP COLUMN review;