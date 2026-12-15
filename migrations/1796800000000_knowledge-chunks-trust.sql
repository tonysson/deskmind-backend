-- Up Migration

-- La confiance accordée au texte d'un chunk : "trusted" (doc officielle) ou "untrusted" (forum, wiki…).
-- Les lignes DÉJÀ en base reçoivent 'untrusted' : on ne sait pas d'où elles viennent, donc par défaut
-- on ne les montre pas au modèle (défaut SÛR). Le prochain `npm run kb:index` remet la bonne valeur.
ALTER TABLE knowledge_chunks
  ADD COLUMN trust text NOT NULL DEFAULT 'untrusted' CHECK (trust IN ('trusted', 'untrusted'));

-- Puis on retire le défaut : chaque INSERT devra dire explicitement d'où vient le texte.
ALTER TABLE knowledge_chunks ALTER COLUMN trust DROP DEFAULT;

-- Down Migration

ALTER TABLE knowledge_chunks DROP COLUMN trust;