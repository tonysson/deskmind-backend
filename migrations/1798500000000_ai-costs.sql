-- Up Migration

-- 7.5a : ce que chaque client nous COÛTE en IA. Une ligne par client, par jour et par service, pas une ligne par appel :
-- la table reste petite (2 services × 30 jours = 60 lignes par client et par mois), et l'addition du mois est immédiate.
CREATE TABLE ai_costs (
  tenant_id text NOT NULL,
  day date NOT NULL, -- en UTC
  service text NOT NULL, -- 'llm' ou 'rerank'
  calls integer NOT NULL DEFAULT 0,
  cost_usd numeric(14, 8) NOT NULL DEFAULT 0, -- numeric et pas float : on additionne des milliers de montants minuscules
  PRIMARY KEY (tenant_id, day, service)
);

-- Down Migration

DROP TABLE ai_costs;