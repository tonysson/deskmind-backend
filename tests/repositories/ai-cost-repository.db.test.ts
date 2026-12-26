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

  it("7.6 : le décompte du mois : ce client seulement, sans le mois d'avant ; sans dépense, une liste vide", async () => {
    const costs = new PgAiCostRepository(pool);
    const other = `${tenant}-lecture`;
    expect((await costs.currentMonthLines(other)).lines).toEqual([]);

    await costs.add(other, "rerank", 0.002);
    await pool.query("INSERT INTO ai_costs VALUES ($1, date_trunc('month', now() AT TIME ZONE 'UTC')::date - 1, 'llm', 9, 9)", [other]);

    const { month, lines } = await costs.currentMonthLines(other);
    expect(lines).toMatchObject([{ service: "rerank", calls: 1, costUsd: 0.002 }]);
    expect(lines[0]!.day).toMatch(new RegExp(`^${month}-\\d\\d$`));
  });
});