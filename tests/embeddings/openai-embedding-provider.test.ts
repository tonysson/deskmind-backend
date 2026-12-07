import type OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { OpenAiEmbeddingProvider } from "../../src/embeddings/openai-embedding-provider.js";

// Un faux client OpenAI : il renvoie un vecteur [longueur du texte, 1] et note chaque requête.
function stubClient(options: { shuffle?: boolean } = {}) {
  const sent: { input: string[]; model: string; dimensions?: number }[] = [];
  const client = {
    embeddings: {
      create: async (params: { input: string[]; model: string; dimensions?: number }) => {
        sent.push(params);
        const data = params.input.map((text, index) => ({ index, embedding: [text.length, 1] }));
        return { data: options.shuffle ? data.reverse() : data, usage: { prompt_tokens: 10, total_tokens: 10 } };
      },
    },
  } as unknown as OpenAI;
  return { client, sent };
}

describe("OpenAiEmbeddingProvider (sans réseau)", () => {
  it("envoie le modèle et la dimension, et renvoie un vecteur par texte", async () => {
    const { client, sent } = stubClient();
    const provider = new OpenAiEmbeddingProvider(client, { dimensions: 2 });

    const vectors = await provider.embedPassages(["a", "bbb"]);

    expect(vectors).toEqual([[1, 1], [3, 1]]);
    expect(sent[0]).toMatchObject({ model: "text-embedding-3-small", dimensions: 2, input: ["a", "bbb"] });
  });

  it("découpe en lots et remet les vecteurs dans l'ordre d'envoi", async () => {
    const { client, sent } = stubClient({ shuffle: true });
    const provider = new OpenAiEmbeddingProvider(client, { batchSize: 2 });

    const vectors = await provider.embedQueries(["a", "bb", "ccc", "dddd", "eeeee"]);

    expect(sent.map((s) => s.input.length)).toEqual([2, 2, 1]); // 3 requêtes
    expect(vectors.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]); // l'ordre est préservé malgré le mélange
  });

  it("compte les tokens consommés et leur coût", async () => {
    const { client } = stubClient();
    const provider = new OpenAiEmbeddingProvider(client, { batchSize: 1 });

    await provider.embedPassages(["a", "b"]);

    expect(provider.usage.tokens).toBe(20);
    expect(provider.usage.costUsd).toBeCloseTo((20 / 1_000_000) * 0.02);
  });
});