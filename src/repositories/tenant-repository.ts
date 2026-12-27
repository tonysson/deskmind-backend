import type pg from "pg";
import type { MonthlySpending } from "./ai-budget-repository.js";

export interface TenantRepository {
  nameOf(tenantId: string): Promise<string>;
}

export interface TenantSpending extends MonthlySpending {
  tenantId: string;
  name: string;
}

// 8.3b : à part de TenantRepository. Le code qui affiche un nom ne reçoit pas, en plus, les dépenses de tout le monde.
export interface TenantSpendingReader {
  currentMonthByTenant(): Promise<TenantSpending[]>;
}

// 8.3a : les clients de DeskMind.
export class PgTenantRepository implements TenantRepository, TenantSpendingReader {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // Client absent de la table (un vieux jeton de dev, par exemple) : on affiche son identifiant plutôt qu'une erreur.
  async nameOf(tenantId: string): Promise<string> {
    const { rows } = await this.db.query<{ name: string }>("SELECT name FROM tenants WHERE id = $1", [tenantId]);
    return rows[0]?.name ?? tenantId;
  }

  // 8.3b : UNE requête pour tous les clients, pas une par client. LEFT JOIN : un client qui n'a rien dépensé reste dans la liste.
  async currentMonthByTenant(): Promise<TenantSpending[]> {
    const { rows } = await this.db.query<TenantSpending>(
      `SELECT t.id AS "tenantId", t.name,
              COALESCE(SUM(c.cost_usd), 0)::float AS "spentUsd",
              b.monthly_budget_usd::float AS "budgetUsd"
       FROM tenants t
       LEFT JOIN ai_budgets b ON b.tenant_id = t.id
       LEFT JOIN ai_costs c ON c.tenant_id = t.id AND c.day >= date_trunc('month', now() AT TIME ZONE 'UTC')::date
       WHERE t.id <> 'deskmind' -- nous ne sommes pas notre propre client
       GROUP BY t.id, b.monthly_budget_usd
       ORDER BY "spentUsd" DESC, t.name`,
    );
    return rows;
  }
}