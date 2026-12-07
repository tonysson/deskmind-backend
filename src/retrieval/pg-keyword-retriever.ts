import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { Retriever, SearchFilter, SearchResult } from "./retriever.js";

// Recherche par mots-clés faite par PostgreSQL (plein texte français, racines sans accents).
// Remplace notre BM25 maison : rien en mémoire, rien à construire au démarrage, et pas d'appel à OpenAI.
export class PgKeywordRetriever implements Retriever {
  readonly mode = "pgkeyword";

  constructor(private readonly repository: KnowledgeChunkRepository) {}

  search(query: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    return this.repository.searchByText(query, filter.tenantId, filter.audiences, k);
  }
}