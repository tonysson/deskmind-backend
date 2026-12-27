-- Up Migration

-- 8.3a : la liste des clients de DeskMind. Jusqu'ici, « factura » n'était qu'un mot recopié de table en table.
CREATE TABLE tenants (
  id text PRIMARY KEY,       -- l'identifiant utilisé partout (« factura »). Il ne change jamais.
  name text NOT NULL,        -- le nom affiché. Il peut changer.
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tenants (id, name) VALUES ('factura', 'Factura'), ('stocky', 'Stocky');

-- Un client déjà utilisé mais absent de la liste ci-dessus : on l'ajoute, avec son identifiant comme nom.
-- Sans ça, les deux contraintes qui suivent refuseraient de se créer.
INSERT INTO tenants (id, name)
SELECT tenant_id, tenant_id FROM users UNION SELECT tenant_id, tenant_id FROM ai_budgets
ON CONFLICT (id) DO NOTHING;

-- La base REFUSE maintenant une invitation ou un budget pour un client qui n'existe pas.
ALTER TABLE users ADD CONSTRAINT users_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id);
ALTER TABLE ai_budgets ADD CONSTRAINT ai_budgets_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id);

-- Down Migration

ALTER TABLE ai_budgets DROP CONSTRAINT ai_budgets_tenant_fk;
ALTER TABLE users DROP CONSTRAINT users_tenant_fk;
DROP TABLE tenants;