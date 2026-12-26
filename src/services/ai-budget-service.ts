import type { Logger } from "../observability/logger.js";
import type { AiBudgetRepository, BudgetAlertLevel } from "../repositories/ai-budget-repository.js";

// Un client sans ligne dans ai_budgets a quand même une limite : un oubli ne doit pas ouvrir une dépense infinie.
export const DEFAULT_MONTHLY_BUDGET_USD = 20;
// Le budget PRÉVIENT. Le plafond, 3 fois plus haut, ARRÊTE : à ce niveau, c'est un script en boucle ou un abus.
export const HARD_LIMIT_FACTOR = 3;

// 7.5b : la RÈGLE du budget, au même endroit pour toutes les routes qui coûtent de l'argent.
export class AiBudgetService {
  constructor(
    private readonly budgets: AiBudgetRepository,
    private readonly logger: Logger,
  ) {}

  // true = la demande peut passer.
  async allows(tenantId: string): Promise<boolean> {
    try {
      const { spentUsd, budgetUsd } = await this.budgets.currentMonth(tenantId);
      const budget = budgetUsd ?? DEFAULT_MONTHLY_BUDGET_USD;
      if (spentUsd < budget) return true;

      const blocked = spentUsd >= budget * HARD_LIMIT_FACTOR;
      await this.alertOnce(tenantId, blocked ? "blocked" : "reached", spentUsd, budget);
      return !blocked;
    } catch (err) {
      // Fail open : le compteur est en panne, pas l'assistant. La limite de débit (3.7e), elle, protège toujours.
      this.logger.error({ event: "budget.check_failed", tenantId, err }, "budget non vérifié : la demande passe");
      return true;
    }
  }

  // Une seule alerte par mois et par niveau : 5 000 alertes identiques, plus personne ne les lit.
  // En leçon 8 (production), l'événement « budget.alert » déclenchera un e-mail ou un message Slack.
  private async alertOnce(tenantId: string, level: BudgetAlertLevel, spentUsd: number, budgetUsd: number): Promise<void> {
    if (!(await this.budgets.claimAlert(tenantId, level))) return;
    this.logger.error(
    { event: "budget.alert", alert: level, tenantId, spentUsd, budgetUsd },
      level === "blocked" ? "plafond atteint : l'IA est coupée pour ce client" : "budget du mois atteint : le service continue",
    );
  }
}