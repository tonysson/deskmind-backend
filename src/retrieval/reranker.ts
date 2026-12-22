// 5.7a : un reranker relit la question ET chaque texte ENSEMBLE, puis donne un score de pertinence.
// Plus précis que la recherche (qui compare des vecteurs calculés à l'avance), mais trop lent pour toute la base :
// on l'utilise pour RECLASSER une vingtaine de candidats déjà trouvés.

export interface RerankedItem {
  index: number; // la position du texte dans la liste ENVOYÉE (0 = le 1er)
  score: number; // pertinence entre 0 et 1, à comparer entre eux (un classement), pas un pourcentage
}

export interface RerankResult {
  ranking: RerankedItem[]; // du plus pertinent au moins pertinent
  model: string;
  searchUnits: number | null; // l'unité facturée par Cohere (null si l'API ne la donne pas)
  durationMs: number;
}

export interface Reranker {
  readonly model: string;
  rerank(query: string, documents: string[], topN: number): Promise<RerankResult>;
}

// 5.7c : POURQUOI le reranking a échoué, dans NOTRE vocabulaire (comme EmbeddingError en 5.1d-1).
// Sans ça, le fail open avale l'erreur : on voit des replis, sans savoir si c'est une limite, une panne ou une clé.
export type RerankErrorKind = "timeout" | "rate_limited" | "auth" | "unavailable" | "invalid_request";

export class RerankError extends Error {
  constructor(
    readonly kind: RerankErrorKind,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RerankError";
  }
}