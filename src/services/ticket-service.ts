import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type { TicketRepository } from "../repositories/ticket-repository.js";
import { decodeCursor, encodeCursor } from "../types/page.js";
import type { Ticket } from "../types/ticket.js";

// 5.2d-3 : ce que renvoie GET /tickets. Le curseur est opaque pour le front (base64url).
export interface TicketListPage {
  items: Ticket[];
  nextCursor: string | null;
  total: number;
}

export class TicketService {
  private readonly repo: TicketRepository;
  constructor(repo: TicketRepository) { this.repo = repo; }

  async list(tenantId: string, query: { limit: number; after?: string }): Promise<TicketListPage> {
    const key = query.after ? decodeCursor(query.after) : null;
    if (query.after && !key) throw new ValidationError("curseur de pagination invalide");
    const page = await this.repo.listPage(tenantId, { limit: query.limit, after: key });
    return { items: page.items, nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null, total: page.total };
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