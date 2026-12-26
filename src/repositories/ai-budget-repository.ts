import type pg from "pg";

export type BudgetAlertLevel = "reached" | "blocked";

export interface MonthlySpending {
  spentUsd: number; // depuis le 1er du mois (UTC, comme ai_costs)
  budgetUsd: number | null; // null = aucun budget enregistré pour ce client
}

export interface AiBudgetRepository {
  currentMonth(tenantId: string): Promise<MonthlySpending>;
  claimAlert(tenantId: string, level: BudgetAlertLevel): Promise<boolean>;
}

const MONTH = "date_trunc('month', now() AT TIME ZONE 'UTC')::date";

// 7.5b : le dépensé (ai_costs) et l'autorisé (ai_budgets) du mois en cours.
export class PgAiBudgetRepository implements AiBudgetRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // Très rapide : la clé primaire de ai_costs commence par (tenant_id, day), et il y a au plus 62 lignes à additionner.
  async currentMonth(tenantId: string): Promise<MonthlySpending> {
    const { rows } = await this.db.query<{ spent: number; budget: number | null }>(
      `SELECT (SELECT COALESCE(SUM(cost_usd), 0) FROM ai_costs WHERE tenant_id = $1 AND day >= ${MONTH})::float AS spent,
              (SELECT monthly_budget_usd FROM ai_budgets WHERE tenant_id = $1)::float AS budget`,
      [tenantId],
    );
    return { spentUsd: rows[0]!.spent, budgetUsd: rows[0]!.budget };
  }

  // true = c'est NOUS qui devons prévenir. Si deux requêtes arrivent ensemble, une seule réussit à insérer la ligne.
  async claimAlert(tenantId: string, level: BudgetAlertLevel): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `INSERT INTO ai_budget_alerts (tenant_id, month, level) VALUES ($1, ${MONTH}, $2) ON CONFLICT DO NOTHING`,
      [tenantId, level],
    );
    return rowCount === 1;
  }
}