import type { Audience, KnowledgeChunk } from "../types/knowledge.js";

export interface SearchFilter {
  tenantId: string;
  audiences: Audience[];
}

export interface SearchResult {
  chunk: KnowledgeChunk;
  score: number;
}

// Le contrat commun à toutes les recherches (mots-clés, vecteurs, hybride, PostgreSQL…).
// Asynchrone : une recherche vectorielle appelle un modèle, et une base de données répond plus tard.
export interface Retriever {
  readonly mode: string;
  search(query: string, filter: SearchFilter, k?: number): Promise<SearchResult[]>;
}

// Le texte que l'on indexe : le chunk PLUS son contexte (titre du document et chemin des titres).
// Sans ça, "Fonctionnalité réservée au plan Enterprise." ne contient même pas le mot "SSO".
// 5.7e : + le contexte (contextual retrieval), entre la section et le texte, quand il existe.
// Sans contexte, le texte indexé est EXACTEMENT celui d'avant : les empreintes (et les vecteurs) restent valables.
export function indexedText(chunk: KnowledgeChunk): string {
  return chunk.context
    ? `${chunk.title}\n${chunk.section}\n${chunk.context}\n${chunk.text}`
    : `${chunk.title}\n${chunk.section}\n${chunk.text}`;
}

// La sécurité d'abord : appliquée par TOUTES les recherches, avant tout calcul de score.
// 3 règles : le bon client, une audience que l'appelant a le droit de lire, et JAMAIS de texte non fiable.
// La 3e ne dépend pas de l'appelant : ce n'est pas un droit, c'est une règle du système.
export function isAllowed(chunk: KnowledgeChunk, filter: SearchFilter): boolean {
  return chunk.tenantId === filter.tenantId && filter.audiences.includes(chunk.audience) && chunk.trust === "trusted";
}