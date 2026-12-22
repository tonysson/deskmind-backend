import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { HybridRetriever } from "./hybrid-retriever.js";
import { KeywordRetriever } from "./keyword-retriever.js";
import { PgKeywordRetriever } from "./pg-keyword-retriever.js";
import { PgVectorRetriever } from "./pg-vector-retriever.js";
import type { QueryRewriter } from "./query-rewriter.js";
import type { Reranker } from "./reranker.js";
import { RerankingRetriever, type RerankInfo } from "./reranking-retriever.js";
import { RewritingRetriever, type RewriteInfo } from "./rewriting-retriever.js";
import type { Retriever } from "./retriever.js";
import { VectorRetriever } from "./vector-retriever.js";

// 5.6b : + hybrid-rewrite (les requêtes réécrites seules) et hybrid-multi (la question d'origine + les réécrites).
// 5.7b : + hybrid-rerank et hybrid-rewrite-rerank (20 candidats reclassés par le reranker).
export const RETRIEVAL_MODES = [
  "keyword", "vector", "pgvector", "pgkeyword", "hybrid", "hybrid-rewrite", "hybrid-multi", "hybrid-rerank", "hybrid-rewrite-rerank",
] as const;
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
  rewriter?: () => Pick<QueryRewriter, "rewrite">; // 5.6b : seulement pour les modes qui réécrivent (appelle un LLM)
  onRewrite?: (info: RewriteInfo) => void;
  reranker?: () => Reranker; // 5.7b : seulement pour les modes *-rerank (appelle Cohere)
  onRerank?: (info: RerankInfo) => void;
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
    case "hybrid-rewrite":
    case "hybrid-multi":
      return rewriting(mode, deps);
    case "hybrid-rerank":
      return reranking(mode, new HybridRetriever(deps.repository(), deps.embeddings()), deps);
    case "hybrid-rewrite-rerank":
      return reranking(mode, rewriting(mode, deps), deps);
  }
}

function rewriting(mode: RetrievalMode, deps: RetrieverDependencies): Retriever {
  if (!deps.rewriter) throw new Error(`Le mode ${mode} a besoin d'un QueryRewriter (LLM)`);
  return new RewritingRetriever(new HybridRetriever(deps.repository(), deps.embeddings()), deps.rewriter(), {
    includeOriginal: mode === "hybrid-multi",
    onRewrite: deps.onRewrite,
  });
}

// 5.7b : le reranker enveloppe TOUT le reste (réécriture comprise) : il reclasse le résultat final.
function reranking(mode: RetrievalMode, inner: Retriever, deps: RetrieverDependencies): Retriever {
  if (!deps.reranker) throw new Error(`Le mode ${mode} a besoin d'un Reranker (Cohere)`);
  return new RerankingRetriever(inner, deps.reranker(), { onRerank: deps.onRerank });
}