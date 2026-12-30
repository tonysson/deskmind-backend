-- Up Migration

-- 9.5b : les réponses de l'agent, avec l'avis de la personne du support qui les a lues.
-- rating reste vide tant que personne n'a cliqué : on saura aussi combien de réponses n'ont PAS d'avis.
CREATE TABLE agent_answers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  text NOT NULL REFERENCES tenants (id),
  ticket_id  text NOT NULL REFERENCES tickets (id) ON DELETE CASCADE, -- ticket supprimé = réponses supprimées
  answer     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  rating     text CHECK (rating IN ('up', 'down')),
  comment    text, -- « ce qui manque », seulement avec un 👎
  rated_at   timestamptz,
  CHECK (comment IS NULL OR rating = 'down'),
  CHECK ((rating IS NULL) = (rated_at IS NULL))
);

-- Down Migration

DROP TABLE agent_answers;