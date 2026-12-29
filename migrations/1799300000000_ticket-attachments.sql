-- Up Migration

-- 9.2a : les captures d'écran jointes à un ticket. Toujours en WebP : le serveur a déjà reconstruit l'image.
-- L'image est dans la base, comme les documents (5.1) : une seule sauvegarde, une seule suppression.
CREATE TABLE ticket_attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   text NOT NULL REFERENCES tickets (id) ON DELETE CASCADE, -- supprimer le ticket supprime ses images
  tenant_id   text NOT NULL REFERENCES tenants (id),
  content     bytea NOT NULL,
  width       integer NOT NULL,
  height      integer NOT NULL,
  uploaded_by text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_attachments_ticket_idx ON ticket_attachments (tenant_id, ticket_id, created_at);

-- Down Migration

DROP TABLE ticket_attachments;