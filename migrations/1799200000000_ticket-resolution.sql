-- Up Migration

-- 9.1c : comment le problème a été réglé, par qui et quand. C'est ce que l'agent relira en 9.3.
ALTER TABLE tickets
  ADD COLUMN resolution text,
  ADD COLUMN closed_by  text, -- l'identifiant de la personne : pas de clé étrangère, elle peut quitter l'entreprise
  ADD COLUMN closed_at  timestamptz;

-- La base refuse un ticket clos sans solution, et une solution sur un ticket encore ouvert.
ALTER TABLE tickets ADD CONSTRAINT tickets_resolution_check
  CHECK ((status = 'closed') = (resolution IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL));

-- Down Migration

ALTER TABLE tickets DROP CONSTRAINT tickets_resolution_check;
ALTER TABLE tickets DROP COLUMN resolution, DROP COLUMN closed_by, DROP COLUMN closed_at;