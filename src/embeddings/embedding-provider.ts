// Transforme des textes en vecteurs (embeddings). Même idée que LlmProvider : une interface,
// plusieurs implémentations (modèle local, API Voyage, OpenAI…), et un faux pour les tests.
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  // Beaucoup de modèles distinguent la QUESTION (courte) du PASSAGE à retrouver (long) :
  // on les encode différemment pour qu'ils se retrouvent dans le même « espace ».
  embedQueries(texts: string[]): Promise<number[][]>;
  embedPassages(texts: string[]): Promise<number[][]>;
}

// 5.1d-1 : ce que coûtent les appels faits par CETTE instance (tokens, et dollars si le prix est connu).
export interface EmbeddingUsage {
  tokens: number;
  costUsd: number | undefined;
}

// Un fournisseur qui COMPTE ce qu'il consomme. Le worker crée une instance par tâche :
// un compteur par document, même quand 4 documents s'indexent en même temps.
export interface MeteredEmbeddingProvider extends EmbeddingProvider {
  readonly usage: EmbeddingUsage;
}