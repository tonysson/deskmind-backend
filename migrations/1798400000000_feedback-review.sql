-- Up Migration

-- 5.9d-3 : l'admin relit les 👎. « et en Business ? » seul est incompréhensible pour lui :
-- on garde aussi la question complète que l'assistant a comprise (5.9b). NULL = la question se suffisait à elle-même.
ALTER TABLE conversation_exchanges ADD COLUMN understood_as text;
ALTER TABLE exchange_feedback ADD COLUMN reviewed_at timestamptz; -- NULL = pas encore traité

-- Un index PARTIEL : seulement les 👎 à traiter. Il reste petit, même avec un million de 👍.
CREATE INDEX exchange_feedback_to_review_idx ON exchange_feedback (rated_at DESC, exchange_id DESC)
  WHERE rating = 'down' AND reviewed_at IS NULL;

-- Down Migration

DROP INDEX exchange_feedback_to_review_idx;
ALTER TABLE exchange_feedback DROP COLUMN reviewed_at;
ALTER TABLE conversation_exchanges DROP COLUMN understood_as;