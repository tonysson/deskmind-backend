-- Up Migration

-- 5.9d : l'avis d'un utilisateur sur UNE réponse. Une table à part : la plupart des échanges n'ont pas d'avis,
-- et un avis a sa propre vie (on le change, on le retire) sans toucher à l'échange.
CREATE TABLE exchange_feedback (
  exchange_id uuid PRIMARY KEY REFERENCES conversation_exchanges (id) ON DELETE CASCADE, -- un seul avis par réponse ; il part avec elle
  rating      text NOT NULL CHECK (rating IN ('up', 'down')),
  reason      text CHECK (reason IN ('incorrect', 'incomplete', 'off_topic', 'outdated')),
  comment     text,                                -- MASQUÉ, comme la question
  rated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (rating = 'down' OR (reason IS NULL AND comment IS NULL)) -- un 👍 ne s'explique pas
);

-- Down Migration

DROP TABLE exchange_feedback;