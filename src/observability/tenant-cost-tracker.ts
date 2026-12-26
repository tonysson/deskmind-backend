import type { AiCostRepository, AiService } from "../repositories/ai-cost-repository.js";
import type { Logger } from "./logger.js";
import { currentContext } from "./request-context.js";

// Tarif public de Cohere au 26/12/2026 : 2 $ pour 1 000 recherches (à vérifier avant un chiffrage officiel).
export const RERANK_USD_PER_UNIT = 0.002;

// 7.5a : range chaque dépense d'IA sur le compte du bon client.
// Le client vient du contexte de la requête (rempli par authenticate, donc par le JWT) : personne n'a à le passer en paramètre.
export class TenantCostTracker {
  constructor(
    private readonly costs: AiCostRepository,
    private readonly logger: Logger,
  ) {}

  // Pas de Promise en retour, exprès : la réponse au client n'attend pas ce rangement, et une panne ici ne la fait pas échouer.
  track(service: AiService, costUsd: number | undefined): void {
    const { tenantId, requestId } = currentContext() ?? {};
    if (costUsd === undefined) {
      // Un modèle absent de pricing.ts serait compté 0 $ : le budget du client ne serait jamais atteint. On le dit.
      this.logger.warn({ event: "cost.unknown_price", service, tenantId, requestId }, "prix inconnu : dépense non comptée");
      return;
    }
    if (!tenantId || costUsd === 0) return; // hors requête, ou gratuit (faux LLM)
    this.costs.add(tenantId, service, costUsd).catch((err: unknown) => {
      this.logger.error({ event: "cost.not_saved", service, tenantId, requestId, costUsd, err }, "dépense non enregistrée");
    });
  }
}