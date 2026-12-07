import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { indexedText, isAllowed, type Retriever, type SearchFilter, type SearchResult } from "./retriever.js";
import { cosineSimilarity } from "./similarity.js";

interface VectorEntry {
  chunk: KnowledgeChunk;
  vector: number[];
}

// Recherche par le SENS : la question et chaque chunk deviennent des vecteurs,
// et on garde les chunks dont le vecteur pointe dans la direction la plus proche.
export class VectorRetriever implements Retriever {
  readonly mode = "vector";

  private constructor(
    private readonly embeddings: EmbeddingProvider,
    private readonly entries: VectorEntry[],
  ) {}

  // Construire l'index coûte cher (un passage dans le modèle par chunk) : c'est fait UNE fois.
  // Une fabrique asynchrone, car un constructeur ne peut pas être `async`.
  static async create(chunks: KnowledgeChunk[], embeddings: EmbeddingProvider): Promise<VectorRetriever> {
    const vectors = await embeddings.embedPassages(chunks.map(indexedText));
    const entries = chunks.map((chunk, i) => ({ chunk, vector: vectors[i] ?? [] }));
    return new VectorRetriever(embeddings, entries);
  }

  async search(query: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const [queryVector] = await this.embeddings.embedQueries([query]);
    if (!queryVector) return [];

    return this.entries
      .filter(({ chunk }) => isAllowed(chunk, filter)) // la sécurité d'abord, comme pour BM25
      .map(({ chunk, vector }) => ({ chunk, score: cosineSimilarity(queryVector, vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}