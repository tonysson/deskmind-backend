import { describe, expect, it } from "vitest";
import type { LlmProvider, LlmRequest, LlmStopReason } from "../../src/llm/llm-provider.js";
import { TicketTriager } from "../../src/services/ticket-triager.js";
import type { Ticket } from "../../src/types/ticket.js";

const ticket: Ticket = {
  id: "f1", tenantId: "factura", customerId: "CUS-0042", subject: "Prélevé deux fois",
  body: "Prélevé deux fois sur ma carte 4970 1234 5678 9012", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z",
};

function stubLlm(text: string, stopReason: LlmStopReason = "end_turn") {
  const requests: LlmRequest[] = [];
  const llm: LlmProvider = {
    name: "stub",
    async complete(request) {
      requests.push(request);
      return { text, toolCalls: [], content: [{ type: "text", text }], model: "stub", stopReason, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  return { llm, requests };
}

describe("TicketTriager", () => {
  it("rend la catégorie et ce qu'il reste à traiter", async () => {
    const { llm } = stubLlm('{"category":"double_charge","remaining":["PDF en panne"]}');
    await expect(new TicketTriager(llm).triage(ticket)).resolves.toEqual({ category: "double_charge", remaining: ["PDF en panne"] });
  });

  it("masque la carte avant l'appel, et ne donne aucun outil au modèle", async () => {
    const { llm, requests } = stubLlm('{"category":"double_charge","remaining":["PDF en panne"]}');
    await new TicketTriager(llm).triage(ticket);
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("4970 1234 5678 9012");
    expect(requests[0]?.tools).toBeUndefined();
  });

  it("refuse une catégorie inventée, un texte libre ou une réponse coupée", async () => {
    const invalid = { name: "LlmError", kind: "invalid_output" };
    await expect(new TicketTriager(stubLlm('{"category":"bug","remaining":[]}').llm).triage(ticket)).rejects.toMatchObject(invalid);
    await expect(new TicketTriager(stubLlm("C'est un double prélèvement").llm).triage(ticket)).rejects.toMatchObject(invalid);
    const cut = stubLlm('{"category":"double_charge","remaining":["PDF en panne"]}', "max_tokens");
    await expect(new TicketTriager(cut.llm).triage(ticket)).rejects.toMatchObject(invalid);
  });
});