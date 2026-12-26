import type { AiBudgetService } from "../services/ai-budget-service.js";
import { authOf } from "./authenticate.js";
import type { CostLimit } from "./rate-limit.js";

// 7.5b : ajoute le budget du mois à la limite de débit. Toutes les routes payantes passent déjà par limit(points) :
// en l'enveloppant, elles sont toutes protégées sans en modifier une seule, et la prochaine le sera aussi.
export function withBudget(limit: CostLimit, budget: Pick<AiBudgetService, "allows">): CostLimit {
  return (points) => {
    const rateLimit = limit(points);
    return (req, res, next) =>
      // Le débit d'abord : un script en boucle est arrêté là, sans même lire le budget.
      rateLimit(req, res, async (error?: unknown) => {
        if (error) return next(error);
        if (await budget.allows(authOf(res).tenantId)) return next();
        // 402 et pas 429 : attendre une minute ne changera rien.
        res.status(402).json({ error: "Le plafond d'utilisation de l'IA est atteint pour ce mois. Contactez votre administrateur." });
      });
  };
}