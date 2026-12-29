-- Up Migration

-- 9.1a : les tickets des clients. Jusqu'ici, ils vivaient en mémoire et repartaient de zéro à chaque démarrage.
CREATE TABLE tickets (
  id          text PRIMARY KEY,                             -- text : comme le ticket_id déjà enregistré dans approval_requests
  tenant_id   text NOT NULL REFERENCES tenants (id),
  customer_id text,                                         -- son identifiant dans le CRM, un autre système : pas de clé étrangère. Vide = prospect
  subject     text NOT NULL,
  body        text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'closed')),
  priority    text CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- « les tickets de mon entreprise, le plus récent d'abord » : exactement le tri de la liste (5.2d)
CREATE INDEX tickets_list_idx ON tickets (tenant_id, created_at DESC, id DESC);

-- Down Migration

DROP TABLE tickets;