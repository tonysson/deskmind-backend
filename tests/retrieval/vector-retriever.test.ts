import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import type { SearchFilter } from "../../src/retrieval/retriever.js";
import { cosineSimilarity } from "../../src/retrieval/similarity.js";
import { VectorRetriever } from "../../src/retrieval/vector-retriever.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

function chunk(id: string, text: string, overrides: Partial<KnowledgeChunk> = {}): KnowledgeChunk {
  return { id, documentId: id, tenantId: "factura", audience: "public", trust: "trusted", title: "Doc", section: "Doc", text, ...overrides };
}

const filter: SearchFilter = { tenantId: "factura", audiences: ["public", "internal"] };

describe("cosineSimilarity", () => {
  it("vaut 1 pour la même direction, 0 pour des directions perpendiculaires, -1 pour des opposées", () => {
    expect(cosineSimilarity([1, 0], [3, 0])).toBeCloseTo(1); // la longueur ne compte pas, seule la direction
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
  });

  it("refuse deux vecteurs de dimensions différentes", () => {
    expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow(/Dimensions/);
  });
});

describe("VectorRetriever", () => {
  // Des vecteurs choisis à la main : "prélevé deux fois" et "double prélèvement" pointent dans la même direction,
  // alors qu'ils n'ont AUCUN mot en commun. C'est exactement ce que BM25 ne sait pas faire.
  const embeddings = new FakeEmbeddingProvider({
    "prélevé deux fois": [1, 0.1, 0],
    "double prélèvement": [0.9, 0.2, 0],
    "relances": [0, 1, 0],
    "SEPA": [0.2, 0, 1],
  });

  it("trouve un passage par le sens, sans mot commun", async () => {
    const retriever = await VectorRetriever.create(
      [chunk("relances", "Les relances partent à 9 h."), chunk("cgv", "Erreur de facturation (double prélèvement) : remboursement.")],
      embeddings,
    );

    const results = await retriever.search("J'ai été prélevé deux fois", filter);
    expect(results[0]?.chunk.id).toBe("cgv");
  });

  it("calcule les vecteurs des chunks une seule fois, à la création", async () => {
    const spy = new FakeEmbeddingProvider({ "x": [1, 0, 0] });
    const retriever = await VectorRetriever.create([chunk("a", "x"), chunk("b", "x")], spy);
    await retriever.search("x", filter);
    await retriever.search("x", filter);

    expect(spy.calls).toHaveLength(3); // 1 lot de passages (2 chunks) + 1 par question
    expect(spy.calls[0]).toHaveLength(2);
  });

  it("ne renvoie jamais un chunk d'un autre tenant, ni un chunk interne au public", async () => {
    const retriever = await VectorRetriever.create(
      [
        chunk("stocky", "double prélèvement", { tenantId: "stocky" }),
        chunk("interne", "double prélèvement", { audience: "internal" }),
        chunk("public", "SEPA"),
      ],
      embeddings,
    );

    const results = await retriever.search("prélevé deux fois", { tenantId: "factura", audiences: ["public"] });
    expect(results.map((r) => r.chunk.id)).toEqual(["public"]);
  });
});