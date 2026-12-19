import type { PageKey } from "../types/page.js";
import type { Ticket } from "../types/ticket.js";

// 5.2d-3 : une page de tickets, des plus récents aux plus anciens. Dans un seul sens (« Charger plus ») :
// la barre latérale est un fil qu'on déroule, pas un tableau qu'on feuillette.
export interface TicketPage {
  items: Ticket[];
  nextKey: PageKey | null; // null = plus rien à charger
  total: number; // le nombre affiché à côté du titre « Tickets »
}

export interface TicketRepository {
  listPage(tenantId: string, query: { limit: number; after: PageKey | null }): Promise<TicketPage>;
  findById(tenantId: string, id: string): Promise<Ticket | undefined>;
}

// Les tickets sont encore EN MÉMOIRE (données de démo). Le contrat est déjà celui d'une vraie base :
// le jour où ils passent dans PostgreSQL, seul ce fichier change (même SQL que les documents en 5.2d).
export class InMemoryTicketRepository implements TicketRepository {
  private readonly tickets = new Map<string, Ticket>();
  constructor(seed: Ticket[] = []) { for (const t of seed) this.tickets.set(t.id, t); }

  async listPage(tenantId: string, query: { limit: number; after: PageKey | null }): Promise<TicketPage> {
    // Le plus récent d'abord ; à date égale, l'id départage (comme (created_at, id) en SQL).
    const position = (t: Ticket) => [Date.parse(t.createdAt), t.id] as const;
    const isOlder = (t: Ticket, key: PageKey) => {
      const [time, id] = position(t);
      const keyTime = Date.parse(key.sortKey);
      return time < keyTime || (time === keyTime && id < key.id);
    };
    const mine = [...this.tickets.values()]
      .filter((t) => t.tenantId === tenantId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
    const rest = query.after ? mine.filter((t) => isOlder(t, query.after!)) : mine;

    const items = rest.slice(0, query.limit);
    const last = items.at(-1);
    return {
      items,
      nextKey: rest.length > query.limit && last ? { sortKey: last.createdAt, id: last.id } : null,
      total: mine.length,
    };
  }

  async findById(tenantId: string, id: string) { const t = this.tickets.get(id); return t?.tenantId === tenantId ? t : undefined; }
}