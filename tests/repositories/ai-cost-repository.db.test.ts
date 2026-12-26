import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgAiCostRepository } from "../../src/repositories/ai-cost-repository.js";

// 7.5a : le compteur dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("PgAiCostRepository (7.5a)", () => {
  const tenant = `test-${randomUUID()}`;
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  // Pas de transaction annulée ici : on veut de VRAIES connexions en parallèle. On efface donc notre faux client.
  afterAll(async () => {
    await pool.query("DELETE FROM ai_costs WHERE tenant_id LIKE $1", [`${tenant}%`]);
    await pool.end();
  });

  it("50 dépenses EN MÊME TEMPS : aucune n'est perdue, et les services restent séparés", async () => {
    const costs = new PgAiCostRepository(pool);
    await Promise.all(Array.from({ length: 50 }, () => costs.add(tenant, "llm", 0.0001035)));
    await costs.add(tenant, "rerank", 0.002);
    await costs.add(`${tenant}-autre`, "llm", 9); // un autre client : ne doit rien changer ici

    const { rows } = await pool.query("SELECT service, calls, cost_usd::float AS cost FROM ai_costs WHERE tenant_id = $1 ORDER BY service", [tenant]);
    expect(rows).toEqual([
      { service: "llm", calls: 50, cost: 0.005175 },
      { service: "rerank", calls: 1, cost: 0.002 },
    ]);
  });
});