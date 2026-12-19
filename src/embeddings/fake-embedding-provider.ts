import type { EmbeddingUsage, MeteredEmbeddingProvider } from "./embedding-provider.js";

// Pour les tests : on décide à la main du vecteur de chaque texte. Rapide, déterministe, sans modèle.
export class FakeEmbeddingProvider implements MeteredEmbeddingProvider {
  readonly model = "fake";
  readonly calls: string[][] = []; // espion : ce qui a été encodé

  constructor(
    private readonly vectors: Record<string, number[]>,
    readonly dimensions = 3,
  ) {}

  // Un « token » par tranche de 4 caractères : une ESTIMATION, suffisante pour tester qu'on compte (ou pas).
  get usage(): EmbeddingUsage {
    return { tokens: this.calls.flat().reduce((sum, text) => sum + Math.ceil(text.length / 4), 0), costUsd: 0 };
  }

  async embedQueries(texts: string[]): Promise<number[][]> {
    return this.lookup(texts);
  }

  async embedPassages(texts: string[]): Promise<number[][]> {
    return this.lookup(texts);
  }

  private lookup(texts: string[]): number[][] {
    this.calls.push(texts);
    return texts.map((text) => {
      // On cherche une clé contenue dans le texte (le texte indexé contient titre + section + texte).
      const key = Object.keys(this.vectors).find((k) => text.includes(k));
      return key ? (this.vectors[key] ?? []) : new Array<number>(this.dimensions).fill(0);
    });
  }
}