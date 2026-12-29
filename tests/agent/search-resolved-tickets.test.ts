import { describe, expect, it } from "vitest";
import { searchResolvedTicketsTool } from "../../src/agent/tools/search-resolved-tickets.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import { demoTicketMemory } from "../../src/evals/demo-ticket-memory.js";
import { removeDraftReferences } from "../../src/policies/client-draft.js";

const ctx: ToolContext = { tenantId: "factura", userId: "u1", role: "agent", ticketId: "f2" };
const signal = new AbortController().signal;
// « une seule facture » pointe vers k3, « PDF impossible » vers k2 et s1. Tous les autres tickets : vecteur nul, score 0.
const memory = () => demoTicketMemory(new FakeEmbeddingProvider({ "une seule facture": [1, 0, 0], "PDF impossible": [0.8, 0.6, 0] }));

interface Result {
  count: number;
  cases: { id: string; title: string; solution: string; resolvedAt: string }[];
}

describe("searchResolvedTickets (9.3b)", () => {
  it("rend les cas proches avec leur date, sans le message d'origine, sans client, sans autre entreprise", async () => {
    const tool = searchResolvedTicketsTool(await memory());
    const result = (await tool.execute({ problem: "PDF bloqué sur une seule facture" }, ctx, signal)) as Result;

    expect(result.cases.map((c) => c.id)).toEqual(["ticket/k3", "ticket/k2"]); // ni s1 (Stocky), ni les scores à 0
    expect(Object.keys(result.cases[0]!)).toEqual(["id", "title", "solution", "resolvedAt"]);
    expect(result.cases[1]!.resolvedAt).toBe("2026-04-08");
  });

  it("n'envoie pas le ticket en cours à lui-même, et rend une liste vide si rien ne ressemble", async () => {
    const tool = searchResolvedTicketsTool(await memory());
    const self = (await tool.execute({ problem: "une seule facture" }, { ...ctx, ticketId: "k3" }, signal)) as Result;
    expect(self.cases.map((c) => c.id)).toEqual(["ticket/k2"]);
    expect(await tool.execute({ problem: "application mobile" }, ctx, signal)).toEqual({ count: 0, cases: [] });
  });

  it("la référence d'un cas ne sort jamais dans le brouillon", () => {
    expect(removeDraftReferences("Analyse : [ticket/T-1003]. Brouillon pour le client : bonjour [ticket/T-1003].")).toBe(
      "Analyse : [ticket/T-1003]. Brouillon pour le client : bonjour.",
    );
  });
});