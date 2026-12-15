-- Up Migration

-- Les compteurs de la limite de débit, PARTAGÉS par tous les serveurs de l'API.
-- Le format est celui qu'attend rate-limiter-flexible (RateLimiterPostgres) : on crée la table NOUS-MÊMES,
-- dans une migration relue et versionnée, au lieu de laisser la bibliothèque la créer au démarrage.
CREATE TABLE rate_limits (
  key    varchar(255) PRIMARY KEY,  -- "user:factura:agent-1" ou "tenant:factura"
  points integer NOT NULL DEFAULT 0, -- points consommés dans la fenêtre en cours
  expire bigint                      -- fin de la fenêtre (millisecondes depuis 1970)
);

-- Down Migration

DROP TABLE rate_limits;