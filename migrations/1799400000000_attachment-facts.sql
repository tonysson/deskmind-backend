-- Up Migration

-- 9.2b : ce que l'IA a lu dans l'image. NULL = pas encore lue. Une image ne change jamais : on la lit, et on la paie, une seule fois.
ALTER TABLE ticket_attachments ADD COLUMN facts jsonb;

-- Down Migration

ALTER TABLE ticket_attachments DROP COLUMN facts;