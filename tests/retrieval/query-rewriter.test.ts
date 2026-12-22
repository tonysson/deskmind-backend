import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { parseQueries, QueryRewriter } from "../../src/retrieval/query-rewriter.js";

describe("QueryRewriter (5.6a)", () => {
  it("envoie le message comme une DONNÉE, et renvoie les requêtes du modèle", async () => {
    const llm = new FakeLlmProvider([JSON.stringify({ queries: ["double prélèvement de l'abonnement", "remboursement d'un prélèvement en double"] })]);

    const result = await new QueryRewriter(llm).rewrite("j'ai été débité 2 fois !!!");

    expect(result.queries).toEqual(["double prélèvement de l'abonnement", "remboursement d'un prélèvement en double"]);
    expect(llm.calls[0]?.operation).toBe("kb.rewrite_query");
    expect(llm.calls[0]?.messages[0]?.content).toContain("<message>\nj'ai été débité 2 fois !!!\n</message>");
    expect(llm.calls[0]?.outputSchema).toBeDefined(); // sortie structurée : pas de prose possible
  });

  it("une réponse coupée est une ERREUR, jamais une requête à moitié écrite", async () => {
    const llm = new FakeLlmProvider([{ text: '{"queries":["double prél', stopReason: "max_tokens" }]);

    await expect(new QueryRewriter(llm).rewrite("…")).rejects.toThrow(/coupée/);
  });
});

describe("parseQueries", () => {
  it("nettoie : espaces, vides, doublons (casse ignorée), et 3 requêtes au plus", () => {
    const text = JSON.stringify({ queries: ["  résiliation   abonnement ", "", "Résiliation abonnement", "préavis", "remboursement", "export"] });

    expect(parseQueries(text)).toEqual(["résiliation abonnement", "préavis", "remboursement"]);
  });

  it("aucune requête utilisable → erreur (l'appelant décidera quoi faire)", () => {
    expect(() => parseQueries(JSON.stringify({ queries: ["  "] }))).toThrow(/vide/);
    expect(() => parseQueries("Voici les requêtes : …")).toThrow(/JSON invalide/);
  });
});