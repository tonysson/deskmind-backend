-- Up Migration

-- 5.4b-3 : l'empreinte du VECTEUR, séparée de celle de la ligne.
-- content_hash couvre tout ce qu'on stocke (texte indexé + tenant + audience + trust) : il dit « la ligne est à jour ».
-- embedding_hash ne couvre que le texte indexé : il dit « le vecteur est encore bon ». Publier (trust) ou changer
-- l'audience change content_hash mais PAS embedding_hash : on met la ligne à jour sans repayer OpenAI.
-- NULL pour les chunks existants : ils seront ré-embeddés UNE fois au prochain passage, puis tout est en ordre.
ALTER TABLE knowledge_chunks ADD COLUMN embedding_hash text;

-- Down Migration

ALTER TABLE knowledge_chunks DROP COLUMN embedding_hash;