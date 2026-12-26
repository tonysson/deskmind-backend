import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import { runIndexJob } from "../../src/jobs/indexing-queue.js";
import type { DocumentGuard } from "../../src/knowledge/import-guard.js";
import { currentContext } from "../../src/observability/request-context.js";
import { type IndexDocumentOptions, KnowledgeIngestionService } from "../../src/services/knowledge-ingestion-service.js";
import { InMemoryChunkRepository, InMemoryDocumentRepository } from "../helpers/knowledge.js";

// Un faux service qui note comment il a été appelé.
function spyIngestion(fail = false) {
  const calls: { documentId: string; options: IndexDocumentOptions | undefined }[] = [];
  const ingestion = {
    async indexDocument(documentId: string, options?: IndexDocumentOptions) {
      calls.push({ documentId, options });
      if (fail) throw new Error("OpenAI 503");
      return { status: "skipped", reason: "missing" } as const;
    },
  } as unknown as KnowledgeIngestionService;
  return { ingestion, calls };
}

describe("runIndexJob", () => {
  it("avant la dernière tentative : isLastAttempt = false (la file réessaiera)", async () => {
    const { ingestion, calls } = spyIngestion();

    await runIndexJob({ id: "job-1", data: { documentId: "factura/tarifs" }, retryCount: 0, retryLimit: 4 }, ingestion);

    expect(calls).toEqual([{ documentId: "factura/tarifs", options: { isLastAttempt: false } }]);
  });

  it("à la dernière tentative (retryCount = retryLimit) : isLastAttempt = true", async () => {
    const { ingestion, calls } = spyIngestion();

    await runIndexJob({ id: "job-1", data: { documentId: "factura/tarifs" }, retryCount: 4, retryLimit: 4 }, ingestion);

    expect(calls[0]?.options).toEqual({ isLastAttempt: true });
  });

  it("laisse remonter l'erreur passagère : c'est elle qui dit à pg-boss de réessayer", async () => {
    const { ingestion } = spyIngestion(true);

    await expect(runIndexJob({ id: "job-1", data: { documentId: "x/y" }, retryCount: 0, retryLimit: 4 }, ingestion)).rejects.toThrow("OpenAI 503");
  });

  it("7.5c : deux documents de deux clients EN MÊME TEMPS : chaque appel à l'IA voit le bon client", async () => {
    const seen: (string | undefined)[] = [];
    const guard: DocumentGuard = {
      // À la place de l'appel au LLM : on attend (l'autre tâche avance), puis on note QUI paierait.
      async check(filename) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        const context = currentContext();
        seen.push(`${filename} → ${context?.tenantId} (${context?.requestId})`);
        return null;
      },
      review: async () => ({ status: "done", flags: [], windows: 1, model: "m", inputTokens: 0, outputTokens: 0, costUsd: 0 }),
    };
    const documents = new InMemoryDocumentRepository();
    const ingestion = new KnowledgeIngestionService(
      documents, new InMemoryChunkRepository(), () => new FakeEmbeddingProvider({}), pino({ level: "silent" }), guard,
    );
    for (const tenantId of ["factura", "stocky"]) {
      const content = `---\nid: ${tenantId}/aide\ntenant: ${tenantId}\ntitle: Aide\nproduct: core\nversion: v4\naudience: public\nlang: fr\nupdated_at: 2026-09-15\n---\n\n# Aide\n\nTexte.\n`;
      await documents.save({
        id: `${tenantId}/aide`, tenantId, filename: `${tenantId}.md`, contentType: "text/markdown",
        content: Buffer.from(content), contentHash: "h1", uploadedBy: "admin-1", origin: "upload",
      });
    }

    await Promise.all(
      ["factura", "stocky"].map((t) => runIndexJob({ id: `job-${t}`, data: { documentId: `${t}/aide` }, retryCount: 0, retryLimit: 4 }, ingestion)),
    );

    expect(seen.sort()).toEqual(["factura.md → factura (job-factura)", "stocky.md → stocky (job-stocky)"]);
    expect(currentContext()).toBeUndefined(); // rien ne déborde hors des tâches
  });
});