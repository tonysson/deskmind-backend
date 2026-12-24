-- Up Migration

-- 5.9a : une conversation = une suite d'échanges d'UN utilisateur avec l'assistant de /ask.
CREATE TABLE conversations (
  id              uuid PRIMARY KEY,
  tenant_id       text NOT NULL,                       -- les deux viennent du JETON, jamais du corps de la requête
  user_id         text NOT NULL,
  title           text NOT NULL,                       -- le début de la 1re question, pour la liste (5.9c)
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now()   -- la durée de conservation part d'ici
);
-- « mes conversations, la plus récente d'abord » (5.9c)
CREATE INDEX conversations_user_idx ON conversations (tenant_id, user_id, last_message_at DESC, id DESC);
-- « les conversations trop vieilles » (la suppression automatique)
CREATE INDEX conversations_last_message_idx ON conversations (last_message_at);

-- Un échange = une question ET sa réponse, sur une seule ligne : l'une n'a pas de sens sans l'autre,
-- et c'est sur un échange entier que porteront le 👍 et le 👎 (5.9d).
CREATE TABLE conversation_exchanges (
  id              uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE, -- supprimer la conversation supprime tout
  question        text NOT NULL,                       -- MASQUÉE (carte, IBAN, secrets) avant d'arriver ici
  scope           text NOT NULL CHECK (scope IN ('all', 'public')), -- cette réponse a-t-elle pu lire l'interne ? (utile en 5.9b)
  answered        boolean NOT NULL,                    -- false = « je ne trouve pas » : précieux, on verra ce qui manque à la doc
  answer          text NOT NULL,
  citations       jsonb NOT NULL,
  model           text,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX conversation_exchanges_order_idx ON conversation_exchanges (conversation_id, created_at);

-- Down Migration

DROP TABLE conversation_exchanges;
DROP TABLE conversations;