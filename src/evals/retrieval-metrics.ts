// Les métriques de la recherche. Fonctions PURES : une liste ordonnée de documents retrouvés,
// une liste de documents attendus, et un chiffre entre 0 et 1.

// Les chunks d'un même document ne comptent qu'une fois, à la place du premier.
export function uniqueInOrder(ids: string[]): string[] {
  return [...new Set(ids)];
}

// Recall@k : quelle PART des documents attendus se trouve dans les k premiers résultats ?
export function recallAtK(retrieved: string[], expected: string[], k: number): number {
  if (expected.length === 0) return 1; // rien à trouver : rien de raté
  const topK = new Set(retrieved.slice(0, k));
  return expected.filter((id) => topK.has(id)).length / expected.length;
}

// Reciprocal rank : 1 si le premier bon document est en 1re position, 1/2 en 2e, 1/3 en 3e… 0 s'il est absent.
// La moyenne sur toutes les questions s'appelle le MRR (Mean Reciprocal Rank).
export function reciprocalRank(retrieved: string[], expected: string[]): number {
  const index = retrieved.findIndex((id) => expected.includes(id));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}