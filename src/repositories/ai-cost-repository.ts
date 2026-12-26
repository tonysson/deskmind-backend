import type pg from "pg";

export type AiService = "llm" | "rerank";

export interface AiCostRepository {
  add(tenantId: string, service: AiService, costUsd: number): Promise<void>;
}

// 7.6 : la lecture, à part de l'écriture : TenantCostTracker n'a besoin que de add, l'écran que de lire.
export interface AiCostReader {
  currentMonthLines(tenantId: string): Promise<{ month: string; lines: AiCostLine[] }>;
}
export interface AiCostLine {
  day: string; // « 2026-12-26 »
  service: AiService;
  calls: number;
  costUsd: number;
}

// 7.5a : le compteur de dépenses de chaque client, dans PostgreSQL.
// En mémoire, il repartirait à zéro à chaque redémarrage, et chaque serveur aurait le sien.
export class PgAiCostRepository implements AiCostRepository, AiCostReader {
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

  // Le mois vient de PostgreSQL, comme le jour dans add : une seule horloge, celle de la base.
  // LEFT JOIN : même sans aucune dépense, on reçoit une ligne avec le mois (et day NULL).
  async currentMonthLines(tenantId: string): Promise<{ month: string; lines: AiCostLine[] }> {
    const { rows } = await this.db.query<{ month: string; day: string | null; service: AiService; calls: number; cost: number }>(
      `SELECT to_char(m.first_day, 'YYYY-MM') AS month, to_char(c.day, 'YYYY-MM-DD') AS day, c.service, c.calls, c.cost_usd::float AS cost
       FROM (SELECT date_trunc('month', now() AT TIME ZONE 'UTC')::date AS first_day) AS m
       LEFT JOIN ai_costs AS c ON c.tenant_id = $1 AND c.day >= m.first_day
       ORDER BY c.day, c.service`,
      [tenantId],
    );
    const lines = rows.flatMap(({ day, service, calls, cost }) => (day === null ? [] : [{ day, service, calls, costUsd: cost }]));
    return { month: rows[0]!.month, lines };
  }
}