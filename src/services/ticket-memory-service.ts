import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { SimilarTicket, TicketMemoryRepository } from "../repositories/ticket-memory-repository.js";

const BATCH = 100;

// On encode le PROBLÈME, jamais la solution : un nouveau ticket n'a qu'un problème, et on compare ce qui est comparable.
const problemText = ({ subject, body }: { subject: string; body: string }) => `${subject}\n\n${body}`.trim();

// 9.3a : la mémoire des tickets résolus.
export class TicketMemoryService {
  constructor(
    private readonly memory: TicketMemoryRepository,
    private readonly embeddings: EmbeddingProvider,
  ) {}

  // Mémorise les tickets clos qui ne le sont pas encore. Rien à faire = aucun appel à OpenAI.
  async rememberClosed(): Promise<number> {
    let total = 0;
    for (;;) {
      const tickets = await this.memory.listMissing(this.embeddings.model, BATCH);
      if (tickets.length === 0) return total;
      const vectors = await this.embeddings.embedPassages(tickets.map(problemText));
      await this.memory.save(this.embeddings.model, tickets.map((t, i) => ({ ticketId: t.ticketId, embedding: vectors[i]! })));
      total += tickets.length;
    }
  }

  // Les tickets clos les plus proches, de CETTE entreprise seulement.
  // Il y a toujours des « plus proches », même sans aucun rapport : le score dit s'il faut les croire.
  async findSimilar(
    tenantId: string,
    problem: { subject: string; body: string },
    { limit = 3, excludeTicketId }: { limit?: number; excludeTicketId?: string } = {},
  ): Promise<SimilarTicket[]> {
    const [vector] = await this.embeddings.embedQueries([problemText(problem)]);
    if (!vector) return [];
    return this.memory.search(tenantId, this.embeddings.model, vector, { limit, excludeTicketId });
  }
}