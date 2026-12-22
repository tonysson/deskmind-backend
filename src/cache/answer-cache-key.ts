import { createHash } from "node:crypto";
import type { SearchFilter } from "../retrieval/retriever.js";

// 5.8a : tout ce qui peut CHANGER la réponse. Oublier un champ ici = servir une mauvaise réponse à quelqu'un.
export interface AnswerCacheKeyParts {
  filter: SearchFilter; // tenant + audiences, du JWT : jamais la réponse interne pour un client, ni celle d'un autre tenant
  question: string; // déjà MASQUÉE (redactSensitive) : aucune donnée sensible n'entre dans le cache
  knowledgeVersion: string; // PgKnowledgeVersionRepository.current : la documentation a changé → autre clé
  pipeline: string; // ce qui fabrique la réponse : modèle, prompt, mode de recherche
}

// Deux façons d'écrire LA MÊME question : majuscules, espaces, ponctuation finale.
// On s'arrête là, EXPRÈS : retirer des mots ou des accents finirait par confondre deux questions différentes.
// Reconnaître « prix du Pro ? » et « combien coûte le Pro ? » est un autre problème (le cache sémantique, 5.8c).
export function normalizeQuestion(question: string): string {
  return question
    .normalize("NFC") // « é » s'écrit de deux façons en Unicode : on en garde une
    .toLowerCase()
    .replace(/\s+/g, " ") // l'espace insécable avant « ? » compte comme un espace
    .replace(/[\s?!.…]+$/, "")
    .trim();
}

// Une empreinte plutôt que le texte : longueur fixe, et la question du client n'est pas lisible dans la clé.
export function answerCacheKey({ filter, question, knowledgeVersion, pipeline }: AnswerCacheKeyParts): string {
  // JSON.stringify et pas une concaténation : « a » + « bc » et « ab » + « c » donneraient la même clé.
  const parts = JSON.stringify([
    filter.tenantId,
    [...filter.audiences].sort(), // [public, internal] et [internal, public] : les mêmes droits
    normalizeQuestion(question),
    knowledgeVersion,
    pipeline,
  ]);
  return createHash("sha256").update(parts).digest("hex");
}