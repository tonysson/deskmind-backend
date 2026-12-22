import { type Reranker, RerankError, type RerankErrorKind } from "./reranker.js";
import { indexedText, type Retriever, type SearchFilter, type SearchResult } from "./retriever.js";

// Ce qu'on veut savoir de chaque reranking : pour l'éval (durée, unités facturées) et, en 5.7c, pour les logs de /ask.
export interface RerankInfo {
  model: string;
  candidates: number; // combien de chunks le reranker a relus
  fallback: boolean; // true = le reranker a échoué : on a gardé l'ordre de la recherche
  error?: RerankErrorKind | "unknown"; // 5.7c : la CAUSE du repli (un repli silencieux est un défaut de production)
  searchUnits: number | null;
  rerankMs: number;
}

export interface RerankingRetrieverOptions {
  candidates?: number; // combien de chunks demander à la recherche AVANT de reclasser (défaut 20)
  onRerank?: (info: RerankInfo) => void;
}

// 5.7b : un Retriever qui ENVELOPPE un autre Retriever, comme RewritingRetriever (5.6b).
// Dedans : chercher LARGE (20 candidats) → le reranker relit question + chunk ensemble → garder les k meilleurs.
// Il ne voit que des candidats déjà filtrés (tenant, audiences) : la sécurité reste dans la recherche.
export class RerankingRetriever implements Retriever {
  readonly mode: string;
  private readonly candidates: number;

  constructor(
    private readonly inner: Retriever,
    private readonly reranker: Reranker,
    private readonly options: RerankingRetrieverOptions = {},
  ) {
    this.mode = `${inner.mode}-rerank`;
    this.candidates = options.candidates ?? 20;
  }

  async search(question: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const found = await this.inner.search(question, filter, Math.max(this.candidates, k));
    if (found.length === 0) return []; // rien à reclasser, rien à payer

    const started = performance.now();
    try {
      // On reclasse avec la question du client (déjà masquée par AskService), pas avec les requêtes réécrites :
      // le reranker lit le besoin COMPLET, bruit compris, et un cross-encoder supporte bien ce bruit.
      const result = await this.reranker.rerank(question, found.map((r) => indexedText(r.chunk)), k);
      this.options.onRerank?.({
        model: result.model,
        candidates: found.length,
        fallback: false,
        searchUnits: result.searchUnits,
        rerankMs: Math.round(performance.now() - started),
      });
      // Le score devient celui du reranker : une pertinence (0 à 1), plus un rang RRF.
      return result.ranking.map((item) => ({ chunk: found[item.index]!.chunk, score: item.score }));
    } catch (error) {
      // Fail open, comme la réécriture : le reranking AMÉLIORE l'ordre, il ne doit pas faire échouer la question.
      this.options.onRerank?.({
        model: this.reranker.model,
        candidates: found.length,
        fallback: true,
        error: error instanceof RerankError ? error.kind : "unknown",
        searchUnits: null,
        rerankMs: Math.round(performance.now() - started),
      });
      return found.slice(0, k);
    }
  }
}