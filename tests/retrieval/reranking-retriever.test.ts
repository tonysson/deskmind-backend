import { describe, expect, it } from "vitest";
import type { EmbeddingProvider } from "../../src/embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../../src/repositories/knowledge-chunk-repository.js";
import { createRetriever } from "../../src/retrieval/create-retriever.js";
import { type Reranker, RerankError, type RerankResult } from "../../src/retrieval/reranker.js";
import { RerankingRetriever, type RerankInfo } from "../../src/retrieval/reranking-retriever.js";
import type { Retriever, SearchFilter, SearchResult } from "../../src/retrieval/retriever.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

const FILTER: SearchFilter = { tenantId: "factura", audiences: ["public"] };

function result(id: string): SearchResult {
  const chunk: KnowledgeChunk = {
    id, documentId: id.split("#")[0]!, tenantId: "factura", audience: "public", trust: "trusted", title: "T", section: "S", text: id,
  };
  return { chunk, score: 0.016 };
}

// Un faux moteur : renvoie toujours la même liste (coupée à k), et note ce qu'on lui demande.
class StubRetriever implements Retriever {
  readonly mode = "hybrid";
  readonly calls: { query: string; filter: SearchFilter; k: number | undefined }[] = [];
  constructor(private readonly ids: string[]) {}
  async search(query: string, filter: SearchFilter, k?: number): Promise<SearchResult[]> {
    this.calls.push({ query, filter, k });
    return this.ids.slice(0, k).map(result);
  }
}

// Un faux reranker : classement donné à l'avance (ou une erreur), et il note les textes reçus.
function stubReranker(ranking: RerankResult["ranking"] | Error) {
  const received: { query: string; documents: string[]; topN: number }[] = [];
  const reranker: Reranker & { received: typeof received } = {
    model: "rerank-v4.0-fast",
    received,
    async rerank(query, documents, topN) {
      received.push({ query, documents, topN });
      if (ranking instanceof Error) throw ranking;
      return { ranking: ranking.slice(0, topN), model: "rerank-v4.0-fast", searchUnits: 1, durationMs: 200 };
    },
  };
  return reranker;
}

describe("RerankingRetriever (5.7b)", () => {
  it("cherche LARGE (20 candidats, même filtre), puis renvoie les k meilleurs selon le reranker, avec SON score", async () => {
    const inner = new StubRetriever(["cgv#2", "cgv#4", "pay#1", "2fa#0"]);
    const reranker = stubReranker([{ index: 1, score: 0.84 }, { index: 3, score: 0.12 }, { index: 0, score: 0.7 }]);
    const retriever = new RerankingRetriever(inner, reranker);

    const results = await retriever.search("prélevé deux fois", FILTER, 2);

    expect(inner.calls).toEqual([{ query: "prélevé deux fois", filter: FILTER, k: 20 }]);
    expect(reranker.received[0]?.documents[1]).toBe("T\nS\ncgv#4"); // le même texte que la recherche (indexedText)
    expect(reranker.received[0]?.topN).toBe(2);
    expect(results.map((r) => [r.chunk.id, r.score])).toEqual([["cgv#4", 0.84], ["2fa#0", 0.12]]);
    expect(retriever.mode).toBe("hybrid-rerank");
  });

  it("reranker en échec → l'ordre de la recherche (fail open), et on SIGNALE la cause (5.7c)", async () => {
    const infos: RerankInfo[] = [];
    const reranker = stubReranker(new RerankError("rate_limited", "trial key: 10 calls/min"));
    const retriever = new RerankingRetriever(new StubRetriever(["a#0", "b#0", "c#0"]), reranker, { onRerank: (info) => infos.push(info) });

    const results = await retriever.search("q", FILTER, 2);

    expect(results.map((r) => r.chunk.id)).toEqual(["a#0", "b#0"]);
    expect(infos).toEqual([
      { model: "rerank-v4.0-fast", candidates: 3, fallback: true, error: "rate_limited", searchUnits: null, rerankMs: expect.any(Number) },
    ]);
  });

  it("une erreur inattendue (pas une RerankError) → repli quand même, cause « unknown »", async () => {
    const infos: RerankInfo[] = [];
    const retriever = new RerankingRetriever(new StubRetriever(["a#0"]), stubReranker(new TypeError("bug")), { onRerank: (info) => infos.push(info) });

    await retriever.search("q", FILTER);

    expect(infos[0]?.error).toBe("unknown");
  });

  it("aucun candidat → aucun appel au reranker (rien à payer)", async () => {
    const reranker = stubReranker([]);

    const results = await new RerankingRetriever(new StubRetriever([]), reranker).search("tarte tatin", FILTER);

    expect(results).toEqual([]);
    expect(reranker.received).toHaveLength(0);
  });

  it("createRetriever : hybrid-rewrite-rerank = le reranker AUTOUR de la réécriture", async () => {
    const retriever = await createRetriever("hybrid-rewrite-rerank", {
      chunks: [],
      embeddings: () => ({}) as EmbeddingProvider,
      repository: () => ({}) as KnowledgeChunkRepository,
      rewriter: () => ({ rewrite: () => Promise.reject(new Error("pas appelé ici")) }),
      reranker: () => stubReranker([]),
    });

    expect(retriever.mode).toBe("hybrid-rewrite-rerank");
  });
});