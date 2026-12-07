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