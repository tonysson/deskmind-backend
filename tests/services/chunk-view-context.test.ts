import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { KnowledgeDocumentService } from "../../src/services/knowledge-document-service.js";
import { InMemoryChunkRepository, InMemoryDocumentRepository, RecordingQueue } from "../helpers/knowledge.js";
import { directory } from "../helpers/users.js";

// 5.7e-2 : l'explorateur reçoit le contexte de chaque chunk (ou null), pour que l'admin le relise.
const MARKDOWN = `---
id: factura/cloture
tenant: factura
title: Clôture
product: core
version: v1
audience: public
lang: fr
updated_at: 2026-12-01
---

# Clôture

Texte.
`;

describe("5.7e-2 : le contexte dans l'explorateur de chunks", () => {
  it("rend le contexte quand il existe, et null sinon", async () => {
    const chunks = new InMemoryChunkRepository();
    const service = new KnowledgeDocumentService(new InMemoryDocumentRepository(), new RecordingQueue(), pino({ level: "silent" }), chunks, directory());
    const admin = { userId: "admin-1", tenantId: "factura", role: "admin" as const };
    await service.submit(admin, { originalName: "cloture.md", bytes: Buffer.from(MARKDOWN) });
    const base = { documentId: "factura/cloture", tenantId: "factura", audience: "public" as const, trust: "untrusted" as const, title: "Clôture", section: "Clôture" };
    await chunks.upsert([
      { chunk: { ...base, id: "factura/cloture#0", text: "Tableau.", context: "Réouverture d'un exercice clôturé.", contextHash: "c" }, contentHash: "h0", embeddingModel: "m", embedding: [] },
      { chunk: { ...base, id: "factura/cloture#1", text: "Autre." }, contentHash: "h1", embeddingModel: "m", embedding: [] },
    ]);

    const page = await service.listChunks(admin, "factura/cloture", { limit: 10 });

    expect(page.items.map((c) => c.context)).toEqual(["Réouverture d'un exercice clôturé.", null]);
  });
});