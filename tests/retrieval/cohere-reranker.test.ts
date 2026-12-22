import { type CohereClientV2, CohereError, CohereTimeoutError } from "cohere-ai";
import { describe, expect, it } from "vitest";
import { CohereReranker, DEFAULT_RERANK_MODEL, toRerankError } from "../../src/retrieval/cohere-reranker.js";
import { RerankError } from "../../src/retrieval/reranker.js";

type RerankArgs = Parameters<CohereClientV2["rerank"]>;

// Un faux client Cohere : renvoie la réponse donnée, et note ce qu'on lui envoie.
function fakeClient(results: { index: number; relevanceScore: number }[]) {
  const calls: RerankArgs[] = [];
  const client = {
    rerank: (...args: RerankArgs) => {
      calls.push(args);
      return Promise.resolve({ results, meta: { billedUnits: { searchUnits: 1 } } });
    },
  } as unknown as Pick<CohereClientV2, "rerank">;
  return { client, calls };
}

describe("CohereReranker (5.7a)", () => {
  it("envoie la question et les textes, et renvoie le classement du plus au moins pertinent", async () => {
    const { client, calls } = fakeClient([
      { index: 2, relevanceScore: 0.41 },
      { index: 0, relevanceScore: 0.93 },
    ]);
    const reranker = new CohereReranker(client);

    const result = await reranker.rerank("double prélèvement", ["cgv art. 7", "2FA", "cgv art. 5"], 2);

    expect(calls[0]?.[0]).toEqual({ model: DEFAULT_RERANK_MODEL, query: "double prélèvement", documents: ["cgv art. 7", "2FA", "cgv art. 5"], topN: 2 });
    expect(calls[0]?.[1]).toEqual({ timeoutInSeconds: 3, maxRetries: 0 }); // pas de réessai : l'appelant gardera l'ordre de la recherche
    expect(result.ranking).toEqual([{ index: 0, score: 0.93 }, { index: 2, score: 0.41 }]); // trié, même si l'API ne l'était pas
    expect(result.searchUnits).toBe(1);
  });

  it("aucun texte → aucun appel (rien à payer)", async () => {
    const { client, calls } = fakeClient([]);

    const result = await new CohereReranker(client).rerank("q", [], 5);

    expect(calls).toHaveLength(0);
    expect(result.ranking).toEqual([]);
  });

  it("topN ne dépasse pas le nombre de textes envoyés", async () => {
    const { client, calls } = fakeClient([{ index: 0, relevanceScore: 0.5 }]);

    await new CohereReranker(client, { model: "rerank-v4.0-fast" }).rerank("q", ["un seul"], 5);

    expect(calls[0]?.[0]).toMatchObject({ model: "rerank-v4.0-fast", topN: 1 });
  });

  it("un index hors de la liste envoyée est une erreur (on ne fait pas confiance aveuglément à l'API)", async () => {
    const { client } = fakeClient([{ index: 7, relevanceScore: 0.9 }]);

    await expect(new CohereReranker(client).rerank("q", ["a", "b"], 2)).rejects.toThrow(/index 7/);
  });
});

describe("toRerankError (5.7c)", () => {
  const kindOf = (error: unknown) => (toRerankError(error) as RerankError).kind;

  it("traduit les erreurs du SDK Cohere dans NOTRE vocabulaire", () => {
    expect(kindOf(new CohereTimeoutError("Timeout"))).toBe("timeout");
    expect(kindOf(new CohereError({ message: "too many", statusCode: 429 }))).toBe("rate_limited");
    expect(kindOf(new CohereError({ message: "bad key", statusCode: 401 }))).toBe("auth");
    expect(kindOf(new CohereError({ message: "down", statusCode: 503 }))).toBe("unavailable");
    expect(kindOf(new CohereError({ message: "network" }))).toBe("unavailable"); // pas de statut = réseau
    expect(kindOf(new CohereError({ message: "bad model", statusCode: 400 }))).toBe("invalid_request");
  });

  it("une erreur qui ne vient pas de Cohere (un bug chez nous) est rendue telle quelle", () => {
    const bug = new TypeError("x is undefined");
    expect(toRerankError(bug)).toBe(bug);
  });

  it("le reranker lève une RerankError quand l'API échoue", async () => {
    const client = { rerank: () => Promise.reject(new CohereError({ message: "too many", statusCode: 429 })) } as unknown as Pick<CohereClientV2, "rerank">;

    await expect(new CohereReranker(client).rerank("q", ["a"], 1)).rejects.toMatchObject({ name: "RerankError", kind: "rate_limited" });
  });
});