import { describe, expect, it } from "vitest";
import { ChunkContextualizer, type ContextualizeResult } from "../../src/knowledge/chunk-contextualizer.js";
import { contextHash, contextualizeChunks } from "../../src/knowledge/contextualize-chunks.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { LlmError } from "../../src/llm/llm-error.js";
import type { IndexedFingerprint } from "../../src/repositories/knowledge-chunk-repository.js";
import { indexedText } from "../../src/retrieval/retriever.js";
import type { KnowledgeChunk, KnowledgeDocument } from "../../src/types/knowledge.js";

const DOC = { id: "factura/cgv", title: "CGV", content: "# CGV\nArticle 6 : conservation 30 jours." } as KnowledgeDocument;
function chunk(n: number): KnowledgeChunk {
  return {
    id: `factura/cgv#${n}`, documentId: "factura/cgv", tenantId: "factura", audience: "public", trust: "trusted",
    title: "CGV", section: `CGV > Article ${n}`, text: `Texte ${n}.`,
  };
}

// Un faux contextualiseur : note les cibles demandées, et écrit « ctx <id> » (ou échoue).
function stub(outcome: "ok" | Error = "ok") {
  const asked: string[][] = [];
  return {
    asked,
    async contextualize(_doc: unknown, chunks: KnowledgeChunk[], targets?: ReadonlySet<string>): Promise<ContextualizeResult> {
      const ids = chunks.map((c) => c.id).filter((id) => !targets || targets.has(id));
      asked.push(ids);
      if (outcome instanceof Error) throw outcome;
      return {
        contexts: new Map(ids.map((id) => [id, `ctx ${id}`])),
        model: "claude-haiku-5-5",
        usage: { inputTokens: 100, outputTokens: 40, cacheWriteTokens: 900, cacheReadTokens: 1800 },
        costUsd: 0.0002,
        durationMs: 1200,
      };
    },
  };
}

const stored = (c: KnowledgeChunk, context: string, hash: string): IndexedFingerprint => ({
  contentHash: "x", embeddingModel: "m", embeddingHash: "y", context, contextHash: hash,
});

describe("contextualizeChunks (5.7e)", () => {
  it("rien en base → le LLM écrit le contexte de chaque chunk, avec son empreinte", async () => {
    const contextualizer = stub();

    const { chunks, report } = await contextualizeChunks(DOC, [chunk(0), chunk(1)], new Map(), contextualizer);

    expect(contextualizer.asked).toEqual([["factura/cgv#0", "factura/cgv#1"]]);
    expect(chunks[1]).toMatchObject({ context: "ctx factura/cgv#1", contextHash: contextHash(DOC, chunk(1)) });
    expect(report).toMatchObject({ generated: 2, reused: 0, failed: false, inputTokens: 1000, cacheReadTokens: 1800 });
  });

  it("même document, même chunk, même prompt → contexte REPRIS (0 appel) : une publication reste gratuite", async () => {
    const contextualizer = stub();
    const existing = new Map([
      ["factura/cgv#0", stored(chunk(0), "déjà là 0", contextHash(DOC, chunk(0)))],
      ["factura/cgv#1", stored(chunk(1), "ancien 1", "empreinte-d-une-autre-version")],
    ]);

    const { chunks, report } = await contextualizeChunks(DOC, [chunk(0), chunk(1)], existing, contextualizer);

    expect(contextualizer.asked).toEqual([["factura/cgv#1"]]); // seulement celui dont l'empreinte a changé
    expect(chunks.map((c) => c.context)).toEqual(["déjà là 0", "ctx factura/cgv#1"]);
    expect(report).toMatchObject({ generated: 1, reused: 1 });
  });

  it("le document change ailleurs → l'empreinte change aussi (le contexte dépend du document ENTIER)", () => {
    const other = { ...DOC, content: DOC.content + "\nArticle 7 : nouveau." };

    expect(contextHash(other, chunk(0))).not.toBe(contextHash(DOC, chunk(0)));
  });

  it("LLM en échec → chunks indexés SANS contexte (fail open), et la cause est donnée", async () => {
    const { chunks, report } = await contextualizeChunks(DOC, [chunk(0), chunk(1)], new Map(), stub(new LlmError("overloaded", "529")));

    expect(chunks.map((c) => c.context)).toEqual([undefined, undefined]);
    expect(report).toMatchObject({ failed: true, error: "overloaded", generated: 0 });
  });

  it("pas de contextualiseur (faux LLM) → on garde les contextes encore valables, on n'en écrit pas", async () => {
    const existing = new Map([["factura/cgv#0", stored(chunk(0), "déjà là", contextHash(DOC, chunk(0)))]]);

    const { chunks, report } = await contextualizeChunks(DOC, [chunk(0), chunk(1)], existing, null);

    expect(chunks.map((c) => c.context)).toEqual(["déjà là", undefined]);
    expect(report).toMatchObject({ generated: 0, reused: 1, failed: false });
  });
});

describe("contextualizeChunks : document d'un seul chunk (5.7f)", () => {
  it("pas d'appel au LLM, pas de contexte : le chunk EST le document", async () => {
    const contextualizer = stub();

    const { chunks, report } = await contextualizeChunks(DOC, [chunk(0)], new Map(), contextualizer);

    expect(contextualizer.asked).toEqual([]);
    expect(chunks[0]).not.toHaveProperty("context");
    expect(report).toMatchObject({ generated: 0, reused: 0, failed: false, costUsd: 0 });
  });
});

describe("ChunkContextualizer : targets (5.7e)", () => {
  it("n'appelle le LLM que pour les chunks demandés", async () => {
    const llm = new FakeLlmProvider(["ctx"]);

    const result = await new ChunkContextualizer(llm).contextualize(DOC, [chunk(0), chunk(1), chunk(2)], new Set(["factura/cgv#2"]));

    expect(llm.calls).toHaveLength(1);
    expect([...result.contexts.keys()]).toEqual(["factura/cgv#2"]);
  });
});

describe("indexedText (5.7e)", () => {
  it("avec contexte : entre la section et le texte ; sans contexte : exactement comme avant", () => {
    expect(indexedText({ ...chunk(0), context: "Durée de conservation." })).toBe("CGV\nCGV > Article 0\nDurée de conservation.\nTexte 0.");
    expect(indexedText(chunk(0))).toBe("CGV\nCGV > Article 0\nTexte 0.");
  });
});