import { NotFoundError } from "../errors.js";
import type { TicketRepository } from "../repositories/ticket-repository.js";

export class TicketService {
  private readonly repo: TicketRepository;

  constructor(repo: TicketRepository) {
    this.repo = repo;
  }

  list(tenantId: string) {
    return this.repo.list(tenantId);
  }

  async get(tenantId: string, id: string) {
    const ticket = await this.repo.findById(tenantId, id);
    if (!ticket) throw new NotFoundError(`Ticket ${id} introuvable`);
    return ticket;
  }
}