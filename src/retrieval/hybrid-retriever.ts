import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { Retriever, SearchFilter, SearchResult } from "./retriever.js";

// Recherche HYBRIDE : le sens (pgvector) ET les mots (plein texte), fusionnés par RRF dans PostgreSQL.
// Un seul embedding (la question), une seule requête SQL.
export class HybridRetriever implements Retriever {
  readonly mode = "hybrid";

  constructor(
    private readonly repository: KnowledgeChunkRepository,
    private readonly embeddings: EmbeddingProvider,
  ) {}

  async search(query: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const [vector] = await this.embeddings.embedQueries([query]);
    if (!vector) return [];
    return this.repository.searchHybrid({
      query,
      vector,
      embeddingModel: this.embeddings.model,
      tenantId: filter.tenantId,
      audiences: filter.audiences,
      k,
    });
  }
}