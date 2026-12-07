import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { Retriever, SearchFilter, SearchResult } from "./retriever.js";

// Même rôle que VectorRetriever, mais les vecteurs sont DÉJÀ en base (calculés par `npm run kb:index`) :
// rien à construire au démarrage. À chaque question : 1 embedding, puis PostgreSQL filtre, compare et trie.
export class PgVectorRetriever implements Retriever {
  readonly mode = "pgvector";

  constructor(
    private readonly repository: KnowledgeChunkRepository,
    private readonly embeddings: EmbeddingProvider,
  ) {}

  async search(query: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const [queryVector] = await this.embeddings.embedQueries([query]);
    if (!queryVector) return [];
    return this.repository.searchByVector(queryVector, this.embeddings.model, filter.tenantId, filter.audiences, k);
  }
}