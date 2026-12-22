import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import type { ContextualizeResult } from "../../src/knowledge/chunk-contextualizer.js";
import { KnowledgeIngestionService } from "../../src/services/knowledge-ingestion-service.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";
import { InMemoryChunkRepository, InMemoryDocumentRepository } from "../helpers/knowledge.js";

const MARKDOWN = `---
id: factura/tarifs
tenant: factura
title: Tarifs
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-09-15
---

# Tarifs

## Starter
15 € par mois.

## Pro
39 € par mois.
`;

// Compte les appels : c'est ce qu'on paie.
class CountingContextualizer {
  calls = 0;
  async contextualize(_doc: unknown, chunks: KnowledgeChunk[], targets?: ReadonlySet<string>): Promise<ContextualizeResult> {
    const ids = chunks.map((c) => c.id).filter((id) => !targets || targets.has(id));
    this.calls += ids.length;
    return {
      contexts: new Map(ids.map((id) => [id, `Prix mensuel du plan (${id}).`])),
      model: "claude-haiku-5-5",
      usage: { inputTokens: 10, outputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0 },
      costUsd: 0.0001,
      durationMs: 5,
    };
  }
}

function setup() {
  const documents = new InMemoryDocumentRepository();
  const chunks = new InMemoryChunkRepository();
  const embeddings = new FakeEmbeddingProvider({});
  const contextualizer = new CountingContextualizer();
  const service = new KnowledgeIngestionService(documents, chunks, () => embeddings, pino({ level: "silent" }), null, contextualizer);
  const save = (content: string, contentHash: string) =>
    documents.save({
      id: "factura/tarifs", tenantId: "factura", filename: "tarifs.md", contentType: "text/markdown",
      content: Buffer.from(content), contentHash, uploadedBy: "kb:import", origin: "repository",
    });
  return { documents, chunks, embeddings, contextualizer, service, save };
}

describe("KnowledgeIngestionService + contextual retrieval (5.7e)", () => {
  it("chaque chunk reçoit un contexte, embeddé avec lui, et le rapport l'enregistre", async () => {
    const { service, save, chunks, embeddings, documents } = setup();
    await save(MARKDOWN, "h1");

    await service.indexDocument("factura/tarifs");

    expect(chunks.rows.get("factura/tarifs#0")?.chunk.context).toBe("Prix mensuel du plan (factura/tarifs#0).");
    expect(embeddings.calls.flat()[0]).toContain("Prix mensuel du plan (factura/tarifs#0)."); // le contexte est DANS l'embedding
    expect((await documents.findById("factura/tarifs"))?.indexReport?.context).toMatchObject({ generated: 2, reused: 0 });
  });

  it("réindexer le même contenu : 0 appel LLM, 0 embedding (les contextes sont repris)", async () => {
    const { service, save, documents, contextualizer, embeddings } = setup();
    await save(MARKDOWN, "h1");
    await service.indexDocument("factura/tarifs");
    const embedded = embeddings.calls.length;

    await documents.markProcessing("factura/tarifs", "h1"); // comme un réessai de la file ou une publication
    const outcome = await service.indexDocument("factura/tarifs");

    expect(contextualizer.calls).toBe(2); // toujours les 2 du 1er passage
    expect(embeddings.calls.length).toBe(embedded);
    expect(outcome).toMatchObject({ status: "indexed", report: { unchanged: 2 } });
  });

  it("le document change : on réécrit les contextes (ils dépendent du document entier)", async () => {
    const { service, save, contextualizer } = setup();
    await save(MARKDOWN, "h1");
    await service.indexDocument("factura/tarifs");

    await save(MARKDOWN.replace("39 €", "42 €"), "h2");
    await service.indexDocument("factura/tarifs");

    expect(contextualizer.calls).toBe(4);
  });
});