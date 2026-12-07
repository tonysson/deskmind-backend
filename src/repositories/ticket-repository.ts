import type { Ticket } from "../types/ticket.js";

export interface TicketRepository {
  list(tenantId: string): Promise<Ticket[]>;
  findById(tenantId: string, id: string): Promise<Ticket | undefined>;
}

export class InMemoryTicketRepository implements TicketRepository {
  private readonly tickets = new Map<string, Ticket>();

  constructor(seed: Ticket[] = []) {
    for (const t of seed) this.tickets.set(t.id, t);
  }


  async list(tenantId: string) {
    return [...this.tickets.values()].filter((t) => t.tenantId === tenantId);
  }

  async findById(tenantId: string, id: string) {
    const t = this.tickets.get(id);
    return t?.tenantId === tenantId ? t : undefined;
  }
}