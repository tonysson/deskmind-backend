import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import type { LlmContentBlock, LlmProvider, LlmRequest, LlmResponse } from "../../src/llm/llm-provider.js";
import { ChunkContextualizer, documentFor } from "../../src/knowledge/chunk-contextualizer.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

function chunk(n: number, text = `Texte du chunk ${n}.`): KnowledgeChunk {
  return {
    id: `factura/cgv#${n}`, documentId: "factura/cgv", tenantId: "factura", audience: "public", trust: "trusted",
    title: "CGV", section: `CGV > Article ${n}`, text,
  };
}
const DOC = { title: "CGV", content: "# CGV\nArticle 6 : conservation 30 jours.\nArticle 7 : remboursement sous 10 jours." };
const blocks = (request: LlmRequest | undefined) => request?.messages[0]?.content as LlmContentBlock[];

describe("ChunkContextualizer (5.7d)", () => {
  it("1 appel par chunk : le MÊME document en 1er bloc (mis en cache), le chunk en 2e bloc", async () => {
    const llm = new FakeLlmProvider(["  Article 6 des CGV Factura : durée de conservation après résiliation.  ", "Article 7 : remboursement."]);

    const result = await new ChunkContextualizer(llm).contextualize(DOC, [chunk(3), chunk(4)]);

    expect(llm.calls).toHaveLength(2);
    expect(blocks(llm.calls[0])[0]).toEqual(blocks(llm.calls[1])[0]); // identique → le cache peut servir
    expect(blocks(llm.calls[0])[0]).toMatchObject({ cache: true });
    expect(blocks(llm.calls[0])[1]).not.toHaveProperty("cache");
    expect(blocks(llm.calls[1])[1]).toMatchObject({ text: expect.stringContaining("Texte du chunk 4.") });
    expect(llm.calls[0]).toMatchObject({ operation: "kb.contextualize_chunk", maxTokens: 200, effort: "low" });
    expect(result.contexts.get("factura/cgv#3")).toBe("Article 6 des CGV Factura : durée de conservation après résiliation."); // nettoyé
  });

  it("le 1er chunk passe SEUL (il écrit le cache), les autres ensuite", async () => {
    const events: string[] = [];
    let n = 0;
    const llm: LlmProvider = {
      name: "spy",
      async complete(): Promise<LlmResponse> {
        const id = n++;
        events.push(`début ${id}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push(`fin ${id}`);
        return { text: "ctx", toolCalls: [], content: [], model: "fake", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };

    await new ChunkContextualizer(llm).contextualize(DOC, [chunk(0), chunk(1), chunk(2)]);

    expect(events.slice(0, 2)).toEqual(["début 0", "fin 0"]); // personne ne démarre avant la fin du 1er
    expect(events.slice(2, 4)).toEqual(["début 1", "début 2"]); // puis en parallèle
  });

  it("une réponse coupée ou vide est une erreur (on n'indexe pas un contexte tronqué)", async () => {
    const llm = new FakeLlmProvider([{ text: "Ce passage des CGV…", stopReason: "max_tokens" }]);

    await expect(new ChunkContextualizer(llm).contextualize(DOC, [chunk(0)])).rejects.toMatchObject({ kind: "invalid_output" });
  });

  it("masque les données repérables avant l'envoi (défense en profondeur)", async () => {
    const llm = new FakeLlmProvider(["ctx"]);

    await new ChunkContextualizer(llm).contextualize(DOC, [chunk(0, "Écrire à jean.dupont@gmail.com")]);

    expect(JSON.stringify(llm.calls[0]?.messages)).not.toContain("jean.dupont@gmail.com");
  });
});

describe("documentFor", () => {
  const chunks = [chunk(0, "a".repeat(40)), chunk(1, "b".repeat(40)), chunk(2, "c".repeat(40)), chunk(3, "d".repeat(40))];

  it("document assez court → le document entier (le même pour tous les chunks)", () => {
    expect(documentFor("tout le document", chunks, 2, 1000)).toBe("tout le document");
  });

  it("document trop long → le chunk et ses voisins, sans dépasser la limite", () => {
    const window = documentFor("x".repeat(5000), chunks, 1, 100);

    expect(window).toContain("b".repeat(40)); // le chunk lui-même
    expect(window.replaceAll("\n", "").length).toBeLessThanOrEqual(100);
    expect(window.split("\n\n")).toHaveLength(2); // lui + un voisin
  });
});