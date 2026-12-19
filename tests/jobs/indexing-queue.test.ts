import { describe, expect, it } from "vitest";
import { runIndexJob } from "../../src/jobs/indexing-queue.js";
import type { IndexDocumentOptions, KnowledgeIngestionService } from "../../src/services/knowledge-ingestion-service.js";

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

    await runIndexJob({ data: { documentId: "factura/tarifs" }, retryCount: 0, retryLimit: 4 }, ingestion);

    expect(calls).toEqual([{ documentId: "factura/tarifs", options: { isLastAttempt: false } }]);
  });

  it("à la dernière tentative (retryCount = retryLimit) : isLastAttempt = true", async () => {
    const { ingestion, calls } = spyIngestion();

    await runIndexJob({ data: { documentId: "factura/tarifs" }, retryCount: 4, retryLimit: 4 }, ingestion);

    expect(calls[0]?.options).toEqual({ isLastAttempt: true });
  });

  it("laisse remonter l'erreur passagère : c'est elle qui dit à pg-boss de réessayer", async () => {
    const { ingestion } = spyIngestion(true);

    await expect(runIndexJob({ data: { documentId: "x/y" }, retryCount: 0, retryLimit: 4 }, ingestion)).rejects.toThrow("OpenAI 503");
  });
});