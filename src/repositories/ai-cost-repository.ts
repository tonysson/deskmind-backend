import type pg from "pg";

export type AiService = "llm" | "rerank";

export interface AiCostRepository {
  add(tenantId: string, service: AiService, costUsd: number): Promise<void>;
}

// 7.5a : le compteur de dépenses de chaque client, dans PostgreSQL.
// En mémoire, il repartirait à zéro à chaque redémarrage, et chaque serveur aurait le sien.
export class PgAiCostRepository implements AiCostRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // UNE requête qui ajoute, au lieu de « lire, additionner, réécrire » : deux appels en même temps
  // liraient le même ancien total, et le deuxième effacerait la dépense du premier.
  async add(tenantId: string, service: AiService, costUsd: number): Promise<void> {
    await this.db.query(
      `INSERT INTO ai_costs (tenant_id, day, service, calls, cost_usd)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2, 1, $3)
       ON CONFLICT (tenant_id, day, service)
       DO UPDATE SET calls = ai_costs.calls + 1, cost_usd = ai_costs.cost_usd + EXCLUDED.cost_usd`,
      [tenantId, service, costUsd],
    );
  }
}