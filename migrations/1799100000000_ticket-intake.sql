-- Up Migration

-- 9.1b : un ticket créé dans DeskMind reçoit un numéro court, facile à dicter au téléphone : T-1001, T-1002…
CREATE SEQUENCE ticket_number_seq START 1001;
ALTER TABLE tickets ALTER COLUMN id SET DEFAULT 'T-' || nextval('ticket_number_seq');

-- L'adresse de la personne qui a écrit : pour lui répondre, même si le CRM ne la connaît pas.
ALTER TABLE tickets ADD COLUMN requester_email text;

-- Down Migration

ALTER TABLE tickets DROP COLUMN requester_email;
ALTER TABLE tickets ALTER COLUMN id DROP DEFAULT;
DROP SEQUENCE ticket_number_seq;