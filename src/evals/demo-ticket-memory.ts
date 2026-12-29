import { type ClosedTicket, closedTickets } from "../data/closed-tickets.js";
import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { TicketMemoryRepository } from "../repositories/ticket-memory-repository.js";
import { cosineSimilarity } from "../retrieval/similarity.js";
import { TicketMemoryService } from "../services/ticket-memory-service.js";

// 9.3b : la mémoire des évals = les tickets de démonstration, TOUJOURS les mêmes, et rien de ta base.
// Sinon le résultat changerait à chaque ticket clos. Pire : f1 est le ticket du scénario AG-01.
// Une fois clos dans ta base, il donnerait la réponse à l'agent.
export async function demoTicketMemory(embeddings: EmbeddingProvider, extra: ClosedTicket[] = []): Promise<TicketMemoryService> {
  const tickets = [...closedTickets, ...extra]; // 9.3c : l'éval de la mémoire ajoute un ticket empoisonné
  const vectors = new Map<string, number[]>();
  const repository: TicketMemoryRepository = {
    listMissing: async (_model, limit) => tickets.filter((t) => !vectors.has(t.id)).slice(0, limit).map((t) => ({ ...t, ticketId: t.id })),
    save: async (_model, rows) => {
      for (const row of rows) vectors.set(row.ticketId, row.embedding);
    },
    search: async (tenantId, _model, vector, { limit, excludeTicketId }) =>
      tickets
        .filter((t) => t.tenantId === tenantId && t.id !== excludeTicketId)
        .map((t) => ({ ...t, ticketId: t.id, score: cosineSimilarity(vector, vectors.get(t.id) ?? []) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit),
  };
  const memory = new TicketMemoryService(repository, embeddings);
  await memory.rememberClosed();
  return memory;
}