import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgAnswerCacheRepository } from "../../src/repositories/answer-cache-repository.js";

// 5.8b : le cache dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("PgAnswerCacheRepository (5.8b)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let cache: PgAnswerCacheRepository<{ answer: string }>;
  let key: string;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    key = `test-${randomUUID()}`;
    client = await pool.connect();
    await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
    cache = new PgAnswerCacheRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("range puis retrouve une réponse ; une clé inconnue donne null", async () => {
    await cache.put(key, "factura", { answer: "39 €" }, 60);
    expect(await cache.get(key)).toEqual({ answer: "39 €" });
    expect(await cache.get("inconnue")).toBeNull();
  });

  it("deux fois la même clé → la dernière réponse gagne, sans erreur", async () => {
    await cache.put(key, "factura", { answer: "a" }, 60);
    await cache.put(key, "factura", { answer: "b" }, 60);
    expect(await cache.get(key)).toEqual({ answer: "b" });
  });

  it("une réponse expirée est introuvable, et le rangement suivant la supprime", async () => {
    await cache.put(key, "factura", { answer: "vieille" }, 0);
    expect(await cache.get(key)).toBeNull();
    await cache.put(`${key}-2`, "factura", { answer: "neuve" }, 60);
    const { rows } = await client.query("SELECT key FROM answer_cache WHERE key LIKE $1", [`${key}%`]);
    expect(rows).toEqual([{ key: `${key}-2` }]);
  });
});