import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import type { RewriteResult } from "../../src/retrieval/query-rewriter.js";
import type { Retriever, SearchFilter, SearchResult } from "../../src/retrieval/retriever.js";
import { RewritingRetriever } from "../../src/retrieval/rewriting-retriever.js";
import { AskService } from "../../src/services/ask-service.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

// 5.6c : /ask = AskService + RewritingRetriever, assemblés comme dans server.ts.
const FILTER: SearchFilter = { tenantId: "factura", audiences: ["public"] };
const cgv: KnowledgeChunk = {
  id: "factura/cgv#4", documentId: "factura/cgv", tenantId: "factura", audience: "public", trust: "trusted",
  title: "CGV", section: "Article 7", text: "7.3. Double prélèvement : remboursement sous 10 jours ouvrés.",
};

// Le moteur de recherche : renvoie cgv#4 quelle que soit la requête, et note les requêtes reçues.
class StubRetriever implements Retriever {
  readonly mode = "hybrid";
  readonly queries: string[] = [];
  async search(query: string): Promise<SearchResult[]> {
    this.queries.push(query);
    return [{ chunk: cgv, score: 1 }];
  }
}

// Le réécrivain : note la question reçue ; renvoie des requêtes, ou échoue.
function stubRewriter(outcome: string[] | Error) {
  const received: string[] = [];
  return {
    received,
    async rewrite(question: string): Promise<RewriteResult> {
      received.push(question);
      if (outcome instanceof Error) throw outcome;
      return { queries: outcome, model: "claude-haiku-5-5", usage: { inputTokens: 750, outputTokens: 40 }, durationMs: 900 };
    },
  };
}

describe("/ask avec réécriture (5.6c)", () => {
  it("le réécrivain reçoit la question MASQUÉE : le numéro de carte ne part jamais vers le LLM de réécriture", async () => {
    const inner = new StubRetriever();
    const rewriter = stubRewriter(["double prélèvement remboursement"]);
    const llm = new FakeLlmProvider(["Remboursé sous 10 jours ouvrés [factura/cgv#4]."]);
    const ask = new AskService(new RewritingRetriever(inner, rewriter, { includeOriginal: false }), llm, llm);

    const result = await ask.ask("Bonjour, débité 2 fois sur ma carte 4111 1111 1111 1111, c'est normal ???", FILTER);

    expect(rewriter.received[0]).not.toContain("4111 1111");
    expect(rewriter.received[0]).toContain("[carte •••• 1111]");
    expect(inner.queries).toEqual(["double prélèvement remboursement"]); // on cherche la requête réécrite
    expect(result.answered).toBe(true);
  });

  it("réécriture en échec → /ask répond quand même (fail open : recherche avec la question)", async () => {
    const inner = new StubRetriever();
    const llm = new FakeLlmProvider(["Remboursé sous 10 jours ouvrés [factura/cgv#4]."]);
    const ask = new AskService(new RewritingRetriever(inner, stubRewriter(new Error("529 overloaded")), { includeOriginal: false }), llm, llm);

    const result = await ask.ask("débité 2 fois", FILTER);

    expect(inner.queries).toEqual(["débité 2 fois"]);
    expect(result.answered).toBe(true);
    expect(result.citations.map((c) => c.chunkId)).toEqual(["factura/cgv#4"]);
  });
});