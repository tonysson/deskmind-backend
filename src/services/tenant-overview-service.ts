import type { AuthContext } from "../auth/auth-context.js";
import { ForbiddenError } from "../errors.js";
import { canViewTenants } from "../policies/operator.js";
import type { TenantSpendingReader } from "../repositories/tenant-repository.js";
import { DEFAULT_MONTHLY_BUDGET_USD, HARD_LIMIT_FACTOR } from "./ai-budget-service.js";

export interface TenantsOverview {
  month: string; // « 2026-12 », en UTC
  tenants: { tenantId: string; name: string; spentUsd: number; budgetUsd: number; limitUsd: number }[];
}

// 8.3b : la vue de l'exploitant. Des CHIFFRES seulement : ce service ne reçoit rien qui sache lire un ticket ou une conversation.
export class TenantOverviewService {
  constructor(private readonly tenants: TenantSpendingReader) {}

  async currentMonth(auth: AuthContext): Promise<TenantsOverview> {
    if (!canViewTenants(auth)) throw new ForbiddenError("Réservé à l'équipe DeskMind");
    const rows = await this.tenants.currentMonthByTenant();
    return {
      month: new Date().toISOString().slice(0, 7),
      tenants: rows.map(({ tenantId, name, spentUsd, budgetUsd }) => {
        const budget = budgetUsd ?? DEFAULT_MONTHLY_BUDGET_USD; // les mêmes valeurs que celles qui coupent l'IA
        return { tenantId, name, spentUsd, budgetUsd: budget, limitUsd: budget * HARD_LIMIT_FACTOR };
      }),
    };
  }
}