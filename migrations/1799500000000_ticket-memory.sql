-- Up Migration

-- 9.3a : le vecteur du PROBLÈME de chaque ticket clos, pour retrouver ceux qui ressemblent à un nouveau ticket.
-- Une table à part : ces données sont calculées. On peut la vider, le worker la remplira de nouveau.
-- Pas de tenant_id ici : il est déjà sur le ticket. Une seule copie, donc aucun risque qu'elles se contredisent.
CREATE TABLE ticket_memory (
  ticket_id       text PRIMARY KEY REFERENCES tickets (id) ON DELETE CASCADE, -- ticket supprimé = oublié
  embedding       vector(1536) NOT NULL,
  embedding_model text NOT NULL, -- deux modèles différents ne se comparent pas
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Down Migration

DROP TABLE ticket_memory;