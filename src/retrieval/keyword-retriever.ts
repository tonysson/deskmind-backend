import type { KnowledgeChunk } from "../types/knowledge.js";
import { indexedText, isAllowed, type Retriever, type SearchFilter, type SearchResult } from "./retriever.js";
import { tokenize } from "./tokenize.js";





interface IndexedChunk {
  chunk: KnowledgeChunk;
  termFrequencies: Map<string, number>; // combien de fois chaque terme apparaît dans le chunk
  length: number; // nombre de termes du chunk
}


// Recherche par mots-clés avec BM25, l'algorithme classique des moteurs de recherche (Lucene, Elasticsearch…).
export class KeywordRetriever implements Retriever {
  readonly mode = "keyword";
  private readonly k1 = 1.2; // à quel point répéter un terme fait monter le score (avec un plafond)
  private readonly b = 0.75; // à quel point on pénalise les chunks longs
  private readonly entries: IndexedChunk[];
  private readonly documentFrequency = new Map<string, number>(); // dans combien de chunks apparaît chaque terme
  private readonly averageLength: number;

  constructor(chunks: KnowledgeChunk[]) {
    this.entries = chunks.map((chunk) => {
      const terms = tokenize(indexedText(chunk));
      const termFrequencies = new Map<string, number>();
      for (const term of terms) termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + 1);
      for (const term of termFrequencies.keys()) {
        this.documentFrequency.set(term, (this.documentFrequency.get(term) ?? 0) + 1);
      }
      return { chunk, termFrequencies, length: terms.length };
    });
    const totalLength = this.entries.reduce((sum, entry) => sum + entry.length, 0);
    this.averageLength = this.entries.length > 0 ? totalLength / this.entries.length : 0;
  }

  async search(query: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const queryTerms = [...new Set(tokenize(query))];
    const n = this.entries.length;

    return this.entries
      // 1) SÉCURITÉ D'ABORD : on ne note même pas ce que l'appelant n'a pas le droit de voir.
      .filter(({ chunk }) => isAllowed(chunk, filter))
      // 2) Score BM25 de chaque chunk autorisé.
      .map((entry) => {
        let score = 0;
        for (const term of queryTerms) {
          const tf = entry.termFrequencies.get(term) ?? 0;
          if (tf === 0) continue;
          const df = this.documentFrequency.get(term) ?? 0;
          // IDF : un terme RARE (ex. "saml") compte beaucoup plus qu'un terme courant (ex. "facture").
          const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
          // TF saturé et normalisé par la longueur : 10 fois le mot ne vaut pas 10 fois plus.
          const norm = tf + this.k1 * (1 - this.b + (this.b * entry.length) / this.averageLength);
          score += idf * ((tf * (this.k1 + 1)) / norm);
        }
        return { chunk: entry.chunk, score };
      })
      // 3) On garde les k meilleurs qui partagent au moins un terme avec la question.
      .filter((result) => result.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}