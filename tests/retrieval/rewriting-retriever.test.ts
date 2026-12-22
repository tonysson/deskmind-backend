import { describe, expect, it } from "vitest";
import type { RewriteResult } from "../../src/retrieval/query-rewriter.js";
import type { Retriever, SearchFilter, SearchResult } from "../../src/retrieval/retriever.js";
import { fuseByRank, RewritingRetriever, type RewriteInfo } from "../../src/retrieval/rewriting-retriever.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

const FILTER: SearchFilter = { tenantId: "factura", audiences: ["public"] };

function result(id: string): SearchResult {
  const chunk: KnowledgeChunk = {
    id, documentId: id.split("#")[0]!, tenantId: "factura", audience: "public", trust: "trusted", title: "", section: "", text: "",
  };
  return { chunk, score: 1 };
}

// Un faux moteur : chaque requête a sa liste de résultats. Il note ce qu'on lui demande.
class StubRetriever implements Retriever {
  readonly mode = "hybrid";
  readonly calls: { query: string; filter: SearchFilter }[] = [];
  constructor(private readonly results: Record<string, string[]>) {}
  async search(query: string, filter: SearchFilter): Promise<SearchResult[]> {
    this.calls.push({ query, filter });
    return (this.results[query] ?? []).map(result);
  }
}

const rewriter = (queries: string[] | Error) => ({
  async rewrite(): Promise<RewriteResult> {
    if (queries instanceof Error) throw queries;
    return { queries, model: "claude-haiku-5-5", usage: { inputTokens: 750, outputTokens: 40 }, durationMs: 900 };
  },
});

describe("RewritingRetriever (5.6b)", () => {
  it("cherche chaque requête réécrite, avec le MÊME filtre, et fusionne les résultats", async () => {
    const inner = new StubRetriever({ "plans et tarifs": ["plans#1", "plans#0"], "connexion SSO": ["sso#0", "plans#1"] });
    const retriever = new RewritingRetriever(inner, rewriter(["plans et tarifs", "connexion SSO"]), { includeOriginal: false });

    const results = await retriever.search("on est 25, quel plan, et Google ?", FILTER, 3);

    expect(inner.calls.map((c) => c.query)).toEqual(["plans et tarifs", "connexion SSO"]); // pas la question brute
    expect(inner.calls.every((c) => c.filter === FILTER)).toBe(true); // le filtre ne vient jamais du LLM
    expect(results.map((r) => r.chunk.id)).toEqual(["plans#1", "sso#0", "plans#0"]); // plans#1 trouvé 2 fois : devant
    expect(retriever.mode).toBe("hybrid-rewrite");
  });

  it("includeOriginal : cherche AUSSI avec la question d'origine (le filet)", async () => {
    const inner = new StubRetriever({});
    const retriever = new RewritingRetriever(inner, rewriter(["double prélèvement"]), { includeOriginal: true });

    await retriever.search("débité 2 fois !!!", FILTER);

    expect(inner.calls.map((c) => c.query)).toEqual(["débité 2 fois !!!", "double prélèvement"]);
    expect(retriever.mode).toBe("hybrid-multi");
  });

  it("réécriture en échec → on cherche avec la question brute (fail open), et on le SIGNALE", async () => {
    const inner = new StubRetriever({ "débité 2 fois": ["cgv#4"] });
    const infos: RewriteInfo[] = [];
    const retriever = new RewritingRetriever(inner, rewriter(new Error("529 overloaded")), {
      includeOriginal: false,
      onRewrite: (info) => infos.push(info),
    });

    const results = await retriever.search("débité 2 fois", FILTER);

    expect(results.map((r) => r.chunk.id)).toEqual(["cgv#4"]);
    expect(infos).toEqual([{ queries: ["débité 2 fois"], fallback: true, model: null, usage: null, rewriteMs: expect.any(Number) }]);
  });
});

describe("fuseByRank", () => {
  it("additionne 1/(60 + rang) : un chunk présent dans deux listes bat un 1er d'une seule liste", () => {
    const fused = fuseByRank([[result("a#0"), result("b#0")], [result("c#0"), result("b#0")]]);

    expect(fused.map((r) => r.chunk.id)).toEqual(["b#0", "a#0", "c#0"]);
    expect(fused[0]?.score).toBeCloseTo(2 / 62, 10);
  });
});