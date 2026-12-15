import { randomUUID } from "node:crypto";
import pg from "pg";
import { RateLimiterRes } from "rate-limiter-flexible";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postgresRateLimiters } from "../../src/middlewares/rate-limit.js";

// Test d'INTÉGRATION (npm run test:db) : la limite est-elle VRAIMENT partagée entre serveurs ?
const databaseUrl = process.env.DATABASE_URL;
const config = { userPoints: 2, tenantPoints: 100, windowSeconds: 60 };

describe.skipIf(!databaseUrl)("limite de débit dans PostgreSQL", () => {
  let pool: pg.Pool;
  const tenant = `test-${randomUUID()}`; // une clé unique : on ne touche pas aux vrais compteurs

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.query("DELETE FROM rate_limits WHERE key LIKE $1", [`%${tenant}%`]);
    await pool.end();
  });

  it("deux serveurs partagent les MÊMES compteurs", async () => {
    const server1 = postgresRateLimiters(pool, config);
    const server2 = postgresRateLimiters(pool, config); // un autre processus, même base

    await server1.perUser.consume(`${tenant}:agent-1`);
    await server2.perUser.consume(`${tenant}:agent-1`);

    // Avec des compteurs en mémoire, le serveur 1 n'aurait vu que 1 point sur 2 : il laisserait passer.
    await expect(server1.perUser.consume(`${tenant}:agent-1`)).rejects.toBeInstanceOf(RateLimiterRes);
  });

  it("si PostgreSQL ne répond plus, la limite tient encore (en mémoire, serveur par serveur)", async () => {
    const broken = new pg.Pool({ connectionString: "postgres://x:y@127.0.0.1:1/none", connectionTimeoutMillis: 500 });
    const limiters = postgresRateLimiters(broken, config);

    await limiters.perUser.consume("agent-1");
    await limiters.perUser.consume("agent-1");
    await expect(limiters.perUser.consume("agent-1")).rejects.toBeInstanceOf(RateLimiterRes);
    await broken.end();
  });
});