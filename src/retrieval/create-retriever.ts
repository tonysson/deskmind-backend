import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { HybridRetriever } from "./hybrid-retriever.js";
import { KeywordRetriever } from "./keyword-retriever.js";
import { PgKeywordRetriever } from "./pg-keyword-retriever.js";
import { PgVectorRetriever } from "./pg-vector-retriever.js";
import type { Retriever } from "./retriever.js";
import { VectorRetriever } from "./vector-retriever.js";

export const RETRIEVAL_MODES = ["keyword", "vector", "pgvector", "pgkeyword", "hybrid"] as const;
export type RetrievalMode = (typeof RETRIEVAL_MODES)[number];

export function parseRetrievalMode(value: string | undefined): RetrievalMode {
  const mode = value ?? "keyword";
  if (!(RETRIEVAL_MODES as readonly string[]).includes(mode)) {
    throw new Error(`Mode de recherche inconnu : ${mode} (attendu : ${RETRIEVAL_MODES.join(", ")})`);
  }
  return mode as RetrievalMode;
}

// Ce dont les recherches peuvent avoir besoin. Les fonctions ne sont appelées que si le mode choisi en a besoin :
// le mode keyword marche sans clé OpenAI, et sans base de données.
export interface RetrieverDependencies {
  chunks: KnowledgeChunk[];
  embeddings: () => EmbeddingProvider;
  repository: () => KnowledgeChunkRepository;
}

// Choisit la recherche selon la configuration : même idée que createLlm().
export async function createRetriever(mode: RetrievalMode, deps: RetrieverDependencies): Promise<Retriever> {
  switch (mode) {
    case "keyword":
      return new KeywordRetriever(deps.chunks);
    case "vector":
      return VectorRetriever.create(deps.chunks, deps.embeddings());
    case "pgvector":
      return new PgVectorRetriever(deps.repository(), deps.embeddings());
    case "pgkeyword":
      return new PgKeywordRetriever(deps.repository());
    case "hybrid":
      return new HybridRetriever(deps.repository(), deps.embeddings());
  }
}