import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import type { TicketMemoryRepository, TicketProblem } from "../../src/repositories/ticket-memory-repository.js";
import { TicketMemoryService } from "../../src/services/ticket-memory-service.js";

function setup(missing: TicketProblem[]) {
  const saved: { ticketId: string; embedding: number[] }[] = [];
  const memory: TicketMemoryRepository = {
    listMissing: async (_model, limit) => missing.slice(0, limit),
    save: async (_model, rows) => {
      saved.push(...rows);
      missing = missing.filter((t) => !rows.some((r) => r.ticketId === t.ticketId));
    },
    search: async () => [],
  };
  const embeddings = new FakeEmbeddingProvider({ PDF: [1, 0, 0] });
  return { service: new TicketMemoryService(memory, embeddings), embeddings, saved };
}

describe("TicketMemoryService (9.3a)", () => {
  it("encode le sujet et le message, puis n'appelle plus OpenAI quand tout est mémorisé", async () => {
    const { service, embeddings, saved } = setup([{ ticketId: "k1", subject: "PDF bloqué", body: "Rien ne sort" }]);

    expect(await service.rememberClosed()).toBe(1);
    expect(saved).toEqual([{ ticketId: "k1", embedding: [1, 0, 0] }]);
    expect(await service.rememberClosed()).toBe(0);
    expect(embeddings.calls).toEqual([["PDF bloqué\n\nRien ne sort"]]);
  });

  it("traite plus de 100 tickets, par lots", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ ticketId: `k${i}`, subject: "PDF", body: "x" }));
    const { service, embeddings } = setup(many);

    expect(await service.rememberClosed()).toBe(150);
    expect(embeddings.calls.map((texts) => texts.length)).toEqual([100, 50]);
  });
});