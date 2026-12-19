import OpenAI from "openai";
import type { EmbeddingUsage, MeteredEmbeddingProvider } from "./embedding-provider.js";
import { EmbeddingError } from "./embedding-error.js";

export interface OpenAiEmbeddingOptions {
  model?: string;
  dimensions?: number;
  batchSize?: number;
}

// Prix en dollars par MILLION de tokens (tarif public d'OpenAI : à vérifier avant un chiffrage officiel).
const PRICE_PER_MTOK: Record<string, number> = {
  "text-embedding-3-small": 0.02,
  "text-embedding-3-large": 0.13,
};

// Adaptateur : traduit notre interface EmbeddingProvider vers l'API d'OpenAI.
// Le client est INJECTÉ (comme pour Anthropic) : en test, on passe un faux client, sans réseau ni clé.
export class OpenAiEmbeddingProvider implements MeteredEmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private readonly batchSize: number;
  private tokens = 0; // tokens consommés depuis la création : ce qu'on paie

  constructor(
    private readonly client: OpenAI,
    options: OpenAiEmbeddingOptions = {},
  ) {
    this.model = options.model ?? "text-embedding-3-small";
    this.dimensions = options.dimensions ?? 1536; // la taille native de text-embedding-3-small
    this.batchSize = options.batchSize ?? 100;
  }

  // Les modèles d'OpenAI ne distinguent pas question et passage : on encode les deux de la même façon.
  embedQueries(texts: string[]): Promise<number[][]> {
    return this.embed(texts);
  }

  embedPassages(texts: string[]): Promise<number[][]> {
    return this.embed(texts);
  }

  get usage(): EmbeddingUsage {
    const price = PRICE_PER_MTOK[this.model];
    return { tokens: this.tokens, costUsd: price === undefined ? undefined : (this.tokens / 1_000_000) * price };
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    // Par lots : une requête HTTP pour 100 textes, plutôt que 100 requêtes.
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      const response = await this.client.embeddings
        .create({ model: this.model, input: batch, dimensions: this.dimensions })
        .catch((error: unknown) => {
          throw toEmbeddingError(error); // 5.1d-1 : on traduit l'erreur du SDK dans NOTRE vocabulaire
        });
      this.tokens += response.usage.total_tokens;
      // On remet dans l'ordre d'envoi grâce à `index`, au lieu de supposer que l'API le respecte.
      const ordered = [...response.data].sort((a, b) => a.index - b.index);
      if (ordered.length !== batch.length) {
        throw new Error(`Embeddings : ${batch.length} textes envoyés, ${ordered.length} vecteurs reçus`);
      }
      vectors.push(...ordered.map((d) => d.embedding));
    }
    return vectors;
  }
}

// 5.1d-1 : erreur du SDK OpenAI → EmbeddingError. Une erreur qui ne vient pas de l'API (un bug chez nous)
// est rendue telle quelle : elle sera traitée comme passagère, et finira en échec après les réessais.
export function toEmbeddingError(error: unknown): unknown {
  if (!(error instanceof OpenAI.APIError) || error instanceof OpenAI.APIUserAbortError) return error;
  const { status, code, message } = error;
  if (status === undefined || status >= 500) return new EmbeddingError("unavailable", message, { cause: error }); // réseau, timeout, 5xx
  if (status === 401 || status === 403) return new EmbeddingError("auth", message, { cause: error });
  // Piège : OpenAI renvoie aussi 429 quand le CRÉDIT est épuisé. Celui-là ne passera pas en attendant.
  if (status === 429) return new EmbeddingError(code === "insufficient_quota" ? "quota" : "rate_limited", message, { cause: error });
  return new EmbeddingError("invalid_request", message, { cause: error }); // 400, 404, 422…
}