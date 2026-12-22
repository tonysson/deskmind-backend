import { type CohereClientV2, CohereError, CohereTimeoutError } from "cohere-ai";
import { type Reranker, RerankError, type RerankResult } from "./reranker.js";

// Le modèle par défaut : la version « fast » (latence basse), multilingue. Changeable par COHERE_RERANK_MODEL.
export const DEFAULT_RERANK_MODEL = "rerank-v5.0-fast";

export interface CohereRerankerOptions {
  model?: string;
  timeoutSeconds?: number;
}

// 5.7a : adaptateur vers l'API Rerank de Cohere. Même principe que OpenAiEmbeddingProvider :
// le client est INJECTÉ (en test, un faux client, sans réseau ni clé).
export class CohereReranker implements Reranker {
  readonly model: string;
  private readonly timeoutSeconds: number;

  constructor(
    private readonly client: Pick<CohereClientV2, "rerank">,
    options: CohereRerankerOptions = {},
  ) {
    this.model = options.model ?? DEFAULT_RERANK_MODEL;
    this.timeoutSeconds = options.timeoutSeconds ?? 3;
  }

  async rerank(query: string, documents: string[], topN: number): Promise<RerankResult> {
    const started = performance.now();
    if (documents.length === 0) return { ranking: [], model: this.model, searchUnits: null, durationMs: 0 }; // rien à payer

    const response = await this.client
      .rerank(
        { model: this.model, query, documents, topN: Math.min(topN, documents.length) },
        // Le reranking est une AMÉLIORATION, sur le chemin de chaque question : on ne veut ni attendre longtemps,
        // ni empiler des réessais. En cas d'échec, l'appelant gardera l'ordre de la recherche (5.7b).
        { timeoutInSeconds: this.timeoutSeconds, maxRetries: 0 },
      )
      .catch((error: unknown) => {
        throw toRerankError(error); // 5.7c : l'erreur du SDK → NOTRE vocabulaire
      });

    // On ne fait pas confiance aveuglément à l'API : un index hors de la liste envoyée est une erreur.
    for (const item of response.results) {
      if (!Number.isInteger(item.index) || item.index < 0 || item.index >= documents.length) {
        throw new Error(`Rerank : index ${item.index} hors de la liste envoyée (${documents.length} textes)`);
      }
    }
    return {
      ranking: [...response.results]
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .map((r) => ({ index: r.index, score: r.relevanceScore })),
      model: this.model,
      searchUnits: response.meta?.billedUnits?.searchUnits ?? null,
      durationMs: Math.round(performance.now() - started),
    };
  }
}

// 5.7c : erreur du SDK Cohere → RerankError. Une erreur qui ne vient pas de l'API (un bug chez nous) est rendue telle quelle.
export function toRerankError(error: unknown): unknown {
  if (error instanceof CohereTimeoutError) return new RerankError("timeout", error.message, { cause: error });
  if (!(error instanceof CohereError)) return error;
  const status = error.statusCode;
  if (status === undefined || status >= 500) return new RerankError("unavailable", error.message, { cause: error }); // réseau, 5xx
  if (status === 401 || status === 403) return new RerankError("auth", error.message, { cause: error });
  if (status === 429) return new RerankError("rate_limited", error.message, { cause: error }); // clé d'essai : 10 appels/min
  return new RerankError("invalid_request", error.message, { cause: error }); // 400, 404, 422…
}