-- Up Migration

-- 8.3b : l'équipe qui exploite DeskMind. Elle a son propre « client », interne et vide : aucun ticket, aucun document.
INSERT INTO tenants (id, name) VALUES ('deskmind', 'DeskMind') ON CONFLICT (id) DO NOTHING;

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('agent', 'team_lead', 'head_of_support', 'admin', 'operator'));

-- Les deux vont TOUJOURS ensemble. Personne ne peut être opérateur ET rattaché à Factura :
-- il verrait alors les tickets de Factura en plus des chiffres de tout le monde.
ALTER TABLE users ADD CONSTRAINT users_operator_check CHECK ((role = 'operator') = (tenant_id = 'deskmind'));

-- Down Migration

DELETE FROM users WHERE tenant_id = 'deskmind'; -- l'ancienne version ne connaît pas ce rôle
ALTER TABLE users DROP CONSTRAINT users_operator_check;
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('agent', 'team_lead', 'head_of_support', 'admin'));
DELETE FROM tenants WHERE id = 'deskmind';