import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgAiBudgetRepository } from "../../src/repositories/ai-budget-repository.js";

// 7.5b : le budget dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("PgAiBudgetRepository (7.5b)", () => {
  const tenant = `test-${randomUUID()}`;
  let pool: pg.Pool;
  let budgets: PgAiBudgetRepository;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    await pool.query("INSERT INTO tenants (id, name) VALUES ($1, $1)", [tenant]); // 8.3a : un budget exige un client
    budgets = new PgAiBudgetRepository(pool);
  });
  afterAll(async () => {
    for (const table of ["ai_costs", "ai_budgets", "ai_budget_alerts"]) await pool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenant]);
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenant]);
    await pool.end();
  });

  it("additionne le mois en cours seulement, tous services confondus", async () => {
    expect(await budgets.currentMonth(tenant)).toEqual({ spentUsd: 0, budgetUsd: null });

    await pool.query("INSERT INTO ai_budgets VALUES ($1, 50)", [tenant]);
    await pool.query(
      `INSERT INTO ai_costs (tenant_id, day, service, calls, cost_usd)
       SELECT $1, date_trunc('month', now() AT TIME ZONE 'UTC')::date + d, s, 1, c
       FROM (VALUES (0, 'llm', 1.5), (0, 'rerank', 2), (-1, 'llm', 100)) AS v (d, s, c)`, // -1 = le dernier jour du mois d'avant
      [tenant],
    );
    expect(await budgets.currentMonth(tenant)).toEqual({ spentUsd: 3.5, budgetUsd: 50 });
  });

  it("20 demandes EN MÊME TEMPS : une seule obtient le droit de prévenir", async () => {
    const claims = await Promise.all(Array.from({ length: 20 }, () => budgets.claimAlert(tenant, "reached")));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await budgets.claimAlert(tenant, "blocked")).toBe(true); // un autre niveau = une autre alerte
  });
});