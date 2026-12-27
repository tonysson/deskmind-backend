-- Up Migration

-- 8.2b : QUI a le droit d'entrer dans DeskMind. Auth0 prouve l'identité ; cette table donne le client et le rôle.
-- Pas de ligne = pas d'accès, même avec un compte Auth0 valide.
CREATE TABLE users (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text, -- text : comme les user_id déjà enregistrés ailleurs
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  tenant_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('agent', 'team_lead', 'head_of_support', 'admin')),
  oidc_subject text UNIQUE, -- l'identifiant chez Auth0. Vide jusqu'à la première connexion.
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Une ligne par navigateur connecté. On garde l'EMPREINTE du cookie, pas le cookie :
-- quelqu'un qui lirait cette table ne pourrait se connecter à la place de personne.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE, -- supprimer un utilisateur le déconnecte partout
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- Down Migration

DROP TABLE sessions;
DROP TABLE users;