-- Up Migration

-- 7.5b : ce que chaque client a le DROIT de dépenser en IA par mois. Une ligne se change sans redéployer l'API.
CREATE TABLE ai_budgets (
  tenant_id text PRIMARY KEY,
  monthly_budget_usd numeric(10, 4) NOT NULL CHECK (monthly_budget_usd > 0)
);
INSERT INTO ai_budgets (tenant_id, monthly_budget_usd) VALUES ('factura', 50), ('stocky', 20);

-- Les alertes déjà envoyées. La clé primaire garantit UNE alerte par client, par mois et par niveau, même avec plusieurs serveurs.
CREATE TABLE ai_budget_alerts (
  tenant_id text NOT NULL,
  month date NOT NULL, -- le 1er du mois, en UTC
  level text NOT NULL, -- 'reached' ou 'blocked'
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month, level)
);

-- Down Migration

DROP TABLE ai_budget_alerts;
DROP TABLE ai_budgets;