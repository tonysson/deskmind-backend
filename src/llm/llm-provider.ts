export type LlmRole = "user" | "assistant";

// --- Outils (leçon 3) ---
// Un message n'est plus forcément du texte : il peut contenir une DEMANDE d'outil (du modèle)
// ou un RÉSULTAT d'outil (de notre code).
export type LlmContentBlock =
  // 5.7d : cache = « tout le prompt JUSQU'À ce bloc compris » peut être mis en cache par le fournisseur (prompt caching).
  | { type: "text"; text: string; cache?: boolean }
  | { type: "image"; mediaType: "image/webp"; base64: string } // 9.2b : une image, envoyée avec le message
  | { type: "tool_use"; id: string; name: string; input: unknown } // le modèle demande un outil
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean } // notre code répond
  // La réflexion du modèle (Claude « pense » avant de répondre). Contenu OPAQUE, propre au fournisseur :
  // on ne le lit pas, on ne le modifie pas, mais on le RENVOIE tel quel dans l'historique d'une boucle d'outils.
  | { type: "reasoning"; provider: string; data: unknown };

export interface LlmMessage {
  role: LlmRole;
  content: string | LlmContentBlock[];
}

// Ce qu'on DÉCRIT au modèle : il ne voit jamais le code de l'outil, seulement ceci.
export interface LlmToolDefinition {
  name: string;
  description: string; // QUAND l'utiliser (et quand ne pas l'utiliser) : c'est ce que lit le modèle pour choisir
  inputSchema: Record<string, unknown>; // JSON Schema des arguments
}

export interface LlmToolCall {
  id: string; // à renvoyer avec le résultat, pour que le modèle sache à quelle demande il correspond
  name: string;
  input: unknown; // NON VALIDÉ : c'est une proposition du modèle
}

export interface LlmRequest {
  operation?: string;
  system?: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  maxTokens: number; // plafond de TOUTE la sortie : réflexion + texte + demandes d'outils
  effort?: LlmEffort; // combien le modèle réfléchit. Absent = le défaut du modèle (medium pour Haiku 5.5)
  // Sorties structurées : JSON Schema que le TEXTE de la réponse doit respecter. Le fournisseur le garantit
  // (décodage contraint), au lieu de l'espérer d'une consigne « réponds en JSON ».
  outputSchema?: Record<string, unknown>;
   // 7.4 : cette conversation va s'allonger et être RENVOYÉE au tour suivant : le fournisseur garde ce qu'il a déjà lu.
  // À ne pas mettre sur un appel unique : écrire dans le cache coûte 1,25 ×, et personne ne le relirait.
  cacheConversation?: boolean;
}

export type LlmEffort = "low" | "medium" | "high";

export interface LlmUsage {
  inputTokens: number; // les tokens lus au prix normal (HORS cache)
  outputTokens: number;
  // 5.7d : prompt caching. Absents quand le cache n'a pas servi.
  cacheWriteTokens?: number; // écrits dans le cache à ce tour (un peu plus cher que le prix normal)
  cacheReadTokens?: number; // relus depuis le cache (beaucoup moins cher)
}

export type LlmStopReason = "end_turn" | "tool_use" | "max_tokens" | "other";

export interface LlmResponse {
  text: string; // les blocs de texte, concaténés
  toolCalls: LlmToolCall[]; // vide si le modèle n'a demandé aucun outil
  content: LlmContentBlock[]; // la réponse complète, à remettre TELLE QUELLE dans l'historique
  model: string;
  stopReason: LlmStopReason;
  usage: LlmUsage;
}

export interface LlmProvider {
  readonly name: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

// --- Streaming ---
// Un flux = une suite de morceaux de texte, puis un "done" qui porte la réponse complète (usage, stopReason…).
export type LlmStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "done"; response: LlmResponse };

export interface LlmStreamProvider {
  readonly name: string;
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent>;
}