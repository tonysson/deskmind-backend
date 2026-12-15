import { describe, expect, it } from "vitest";
import { searchKnowledgeTool } from "../../src/agent/tools/search-knowledge.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";
import { StubRetriever } from "../helpers/ask.js";

const chunk: KnowledgeChunk = {
  id: "factura/cgv-abonnement-remboursement#4",
  documentId: "factura/cgv-abonnement-remboursement",
  tenantId: "factura",
  audience: "public",
  trust: "trusted",
  title: "CGV",
  section: "Article 7 > 7.3",
  text: "Remboursement intégral sous 10 jours ouvrés.",
};

const ctx: ToolContext = { tenantId: "factura", userId: "u1", role: "agent", customerId: "CUS-0042" };
const signal = new AbortController().signal;

describe("searchKnowledge", () => {
  it("cherche avec le filtre du CONTEXTE et renvoie des extraits citables", async () => {
    const retriever = new StubRetriever([chunk]);
    const tool = searchKnowledgeTool(retriever);

    const result = await tool.execute(tool.args.parse({ query: "  délai remboursement  " }), ctx, signal);

    expect(retriever.filters).toEqual([{ tenantId: "factura", audiences: ["public", "internal"] }]);
    expect(result).toEqual({
      count: 1,
      sources: [{ id: chunk.id, title: "CGV > Article 7 > 7.3", audience: "public", text: chunk.text }],
    });
  });

  it("ignore un tenant glissé dans les arguments", async () => {
    const retriever = new StubRetriever([]);
    const tool = searchKnowledgeTool(retriever);

    await tool.execute(tool.args.parse({ query: "SSO", tenantId: "stocky" }), ctx, signal);

    expect(retriever.filters[0]?.tenantId).toBe("factura");
  });

  it("refuse une requête vide ou trop longue", () => {
    const tool = searchKnowledgeTool(new StubRetriever());

    expect(tool.args.safeParse({ query: "  " }).success).toBe(false);
    expect(tool.args.safeParse({ query: "x".repeat(301) }).success).toBe(false);
  });
});