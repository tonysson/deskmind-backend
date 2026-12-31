import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type { TicketFilter, TicketRepository } from "../repositories/ticket-repository.js";
import type { Ticket } from "../types/ticket.js";

// Ce que renvoie GET /tickets : une page, et de quoi dessiner les onglets et les numéros.
export interface TicketListPage {
  items: Ticket[];
  page: number; // la page vraiment rendue (voir list)
  pageCount: number; // au moins 1, même sans ticket
  counts: Record<TicketFilter, number>;
}

export class TicketService {
  private readonly repo: TicketRepository;
  constructor(repo: TicketRepository) { this.repo = repo; }

  async list(tenantId: string, query: { filter: TicketFilter; page: number; limit: number }): Promise<TicketListPage> {
    const { filter, limit } = query;
    const counts = await this.repo.count(tenantId);
    const pageCount = Math.max(1, Math.ceil(counts[filter] / limit));
    // On vient de clore le seul ticket de la dernière page : elle n'existe plus. On rend la dernière qui existe, pas une page vide.
    const page = Math.min(query.page, pageCount);
    const items = await this.repo.list(tenantId, { filter, limit, offset: (page - 1) * limit });
    return { items, page, pageCount, counts };
  }

  async get(tenantId: string, id: string) {
    const ticket = await this.repo.findById(tenantId, id);
    if (!ticket) throw new NotFoundError(`Ticket ${id} introuvable`);
    return ticket;
  }

  // 9.1c : pas de ticket clos sans solution. Masquée avant d'être enregistrée, comme le message (9.1b).
  async close(auth: AuthContext, id: string, resolution: string): Promise<Ticket> {
    const closed = await this.repo.close(auth.tenantId, id, { resolution: redactSensitive(resolution).text, closedBy: auth.userId });
    if (closed) return closed;
    await this.get(auth.tenantId, id); // introuvable → 404
    throw new ConflictError("Ce ticket est déjà clos"); // il existe, donc quelqu'un l'a clos avant → 409
  }
}