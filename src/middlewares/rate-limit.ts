import type { RequestHandler } from "express";
import type pg from "pg";
import { type RateLimiterAbstract, RateLimiterMemory, RateLimiterPostgres, RateLimiterRes } from "rate-limiter-flexible";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";
import { authOf } from "./authenticate.js";

// Combien de « points » on accorde par fenêtre. Un point ≈ un appel LLM : on limite le COÛT, pas le nombre de requêtes.
export interface RateLimitConfig {
  userPoints: number; // par utilisateur (un compte volé, un script qui boucle)
  tenantPoints: number; // par client (toute une entreprise : protège notre facture et les autres clients)
  windowSeconds: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = { userPoints: 30, tenantPoints: 300, windowSeconds: 60 };

export interface RateLimiters {
  perUser: RateLimiterAbstract;
  perTenant: RateLimiterAbstract;
}

// En mémoire : pour les tests et le dev. Attention : chaque serveur a SES compteurs.
// Avec 3 serveurs derrière un répartiteur de charge, la vraie limite devient 3 × la limite.
export function memoryRateLimiters(config: RateLimitConfig = DEFAULT_RATE_LIMITS): RateLimiters {
  return {
    perUser: new RateLimiterMemory({ keyPrefix: "user", points: config.userPoints, duration: config.windowSeconds }),
    perTenant: new RateLimiterMemory({ keyPrefix: "tenant", points: config.tenantPoints, duration: config.windowSeconds }),
  };
}

// En PostgreSQL : des compteurs PARTAGÉS par tous les serveurs (un UPSERT atomique par appel).
// La table vient de NOTRE migration (tableCreated: true) : une bibliothèque ne crée pas de tables en production.
// Si PostgreSQL ne répond plus, insuranceLimiter prend le relais en mémoire : on limite encore, serveur par serveur,
// plutôt que de tout bloquer (fail closed) ou de tout laisser passer (fail open).
export function postgresRateLimiters(pool: pg.Pool, config: RateLimitConfig = DEFAULT_RATE_LIMITS): RateLimiters {
  const fallback = memoryRateLimiters(config);
  const common = { storeClient: pool, storeType: "pool", tableName: "rate_limits", tableCreated: true, duration: config.windowSeconds };
  return {
    perUser: new RateLimiterPostgres({ ...common, keyPrefix: "user", points: config.userPoints, insuranceLimiter: fallback.perUser }),
    perTenant: new RateLimiterPostgres({ ...common, keyPrefix: "tenant", points: config.tenantPoints, insuranceLimiter: fallback.perTenant }),
  };
}

// Lit la configuration (en production, on ajuste sans redéployer le code).
export function rateLimitConfigFromEnv(env: NodeJS.ProcessEnv): RateLimitConfig {
  const read = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} doit être un entier positif`);
    return value;
  };
  return {
    userPoints: read("RATE_LIMIT_USER_POINTS", DEFAULT_RATE_LIMITS.userPoints),
    tenantPoints: read("RATE_LIMIT_TENANT_POINTS", DEFAULT_RATE_LIMITS.tenantPoints),
    windowSeconds: read("RATE_LIMIT_WINDOW_SECONDS", DEFAULT_RATE_LIMITS.windowSeconds),
  };
}

export type CostLimit = (points: number) => RequestHandler;

// Le middleware, à poser APRÈS authenticate (la clé vient du JETON, jamais du corps de la requête),
// et AVANT le contrôleur : une requête refusée ne coûte aucun appel à OpenAI ni à Anthropic.
export function costLimit(limiters: RateLimiters, logger: Logger): CostLimit {
  return (points) => async (_req, res, next) => {
    const auth = authOf(res);
    try {
      await limiters.perUser.consume(`${auth.tenantId}:${auth.userId}`, points);
      await limiters.perTenant.consume(auth.tenantId, points);
      next();
    } catch (error) {
      // La bibliothèque REJETTE avec un RateLimiterRes quand la limite est atteinte. Tout le reste est une vraie panne.
      if (!(error instanceof RateLimiterRes)) throw error;
      const retryAfter = Math.max(1, Math.ceil(error.msBeforeNext / 1000));
      logger.warn({ event: "http.rate_limited", ...currentContext(), points, retryAfter }, "limite de débit atteinte");
      res.setHeader("Retry-After", String(retryAfter)); // le client SAIT quand réessayer (comme l'API d'Anthropic)
      res.status(429).json({ error: `Trop de demandes. Réessayez dans ${retryAfter} s.` });
    }
  };
}