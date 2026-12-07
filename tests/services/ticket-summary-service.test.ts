import { describe, expect, it } from "vitest";
import { NotFoundError } from "../../src/errors.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import type { LlmProvider } from "../../src/llm/llm-provider.js";
import { InMemoryTicketRepository } from "../../src/repositories/ticket-repository.js";
import { TicketService } from "../../src/services/ticket-service.js";
import { TicketSummaryService } from "../../src/services/ticket-summary-service.js";
import type { Ticket } from "../../src/types/ticket.js";

const ticket: Ticket = {
  id: "t1",
  tenantId: "acme",
  subject: "Facture en double",
  body: "J'ai été prélevé deux fois ce mois-ci.",
  status: "open",
  priority: null,
  createdAt: "2026-11-28T09:00:00Z",
};

function buildService(llm: LlmProvider) {
  const tickets = new TicketService(new InMemoryTicketRepository([ticket]));
  return new TicketSummaryService(tickets, llm);
}

describe("TicketSummaryService", () => {
  it("renvoie le résumé du LLM et lui envoie le contenu du ticket", async () => {
    const llm = new FakeLlmProvider(["  Le client signale un double prélèvement.  "]);

    const result = await buildService(llm).summarize("acme", "t1");

    expect(result).toEqual({ ticketId: "t1", summary: "Le client signale un double prélèvement.", model: "fake" });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.operation).toBe("ticket.summary");
    expect(llm.calls[0]?.messages[0]?.content).toContain("prélevé deux fois");
  });

  it("n'appelle PAS le LLM pour le ticket d'un autre tenant", async () => {
    const llm = new FakeLlmProvider();

    await expect(buildService(llm).summarize("globex", "t1")).rejects.toBeInstanceOf(NotFoundError);
    expect(llm.calls).toHaveLength(0);
  });

  it("refuse une réponse coupée par max_tokens", async () => {
    const truncated: LlmProvider = {
      name: "truncated",
      complete: async () => ({ text: "Le client signale un dou", model: "fake", toolCalls: [], content: [], stopReason: "max_tokens", usage: { inputTokens: 10, outputTokens: 5 } }),
    };

    await expect(buildService(truncated).summarize("acme", "t1")).rejects.toMatchObject({ kind: "invalid_output" });
  });
});