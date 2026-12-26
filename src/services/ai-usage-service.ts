import type { AuthContext } from "../auth/auth-context.js";
import { ForbiddenError } from "../errors.js";
import { canViewAiUsage } from "../policies/ai-usage.js";
import type { AiBudgetRepository } from "../repositories/ai-budget-repository.js";
import type { AiCostReader, AiService } from "../repositories/ai-cost-repository.js";
import { DEFAULT_MONTHLY_BUDGET_USD, HARD_LIMIT_FACTOR } from "./ai-budget-service.js";

export interface MonthlyAiUsage {
  month: string; // « 2026-12 », en UTC
  spentUsd: number;
  budgetUsd: number; // au-delà : une alerte
  limitUsd: number; // au-delà : l'IA est coupée
  services: { service: AiService; calls: number; costUsd: number }[]; // le plus cher d'abord
  // Seulement les jours où il y a eu une dépense, avec la part de chaque service (7.6b).
  days: { day: string; costUsd: number; byService: Partial<Record<AiService, number>> }[];
}

// 7.6 : le décompte du mois, pour l'écran. Il LIT ; la décision de couper reste dans AiBudgetService.
export class AiUsageService {
  constructor(
    private readonly costs: AiCostReader,
    private readonly budgets: Pick<AiBudgetRepository, "currentMonth">,
  ) {}

  // Pas de paramètre « tenantId » : un admin de Factura ne peut même pas DEMANDER les chiffres de Stocky.
  async currentMonth(auth: AuthContext): Promise<MonthlyAiUsage> {
    if (!canViewAiUsage(auth)) throw new ForbiddenError("Réservé aux admins");
    const [{ month, lines }, { spentUsd, budgetUsd }] = await Promise.all([
      this.costs.currentMonthLines(auth.tenantId),
      this.budgets.currentMonth(auth.tenantId), // le même total que celui qui déclenche l'alerte et le plafond
    ]);
    const services = new Map<AiService, { calls: number; costUsd: number }>();
    const days = new Map<string, Partial<Record<AiService, number>>>();
    for (const { day, service, calls, costUsd } of lines) {
      const total = services.get(service) ?? { calls: 0, costUsd: 0 };
      services.set(service, { calls: total.calls + calls, costUsd: total.costUsd + costUsd });
      days.set(day, { ...days.get(day), [service]: costUsd }); // une seule ligne par jour et par service (clé primaire)
    }
    const budget = budgetUsd ?? DEFAULT_MONTHLY_BUDGET_USD;
    return {
      month,
      spentUsd,
      budgetUsd: budget,
      limitUsd: budget * HARD_LIMIT_FACTOR,
      services: [...services].map(([service, total]) => ({ service, ...total })).sort((a, b) => b.costUsd - a.costUsd),
      days: [...days].map(([day, byService]) => ({
        day,
        costUsd: Object.values(byService).reduce((sum, cost) => sum + cost, 0),
        byService,
      })),
    };
  }
}