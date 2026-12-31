import type pg from "pg";
import type { NewTicket, Ticket, TicketPriority, TicketStatus } from "../types/ticket.js";

// Les onglets de la liste. « open » = tout ce qui n'est pas clos (donc aussi « triaged »).
export const TICKET_FILTERS = ["open", "closed", "all"] as const;
export type TicketFilter = (typeof TICKET_FILTERS)[number];

export interface TicketListQuery {
  filter: TicketFilter;
  limit: number;
  offset: number; // combien de tickets sauter : (page - 1) × limit
}

export interface TicketClosing {
  resolution: string;
  closedBy: string;
}

export interface TicketRepository {
  list(tenantId: string, query: TicketListQuery): Promise<Ticket[]>; // du plus récent au plus ancien
  count(tenantId: string): Promise<Record<TicketFilter, number>>; // le nombre affiché sur chaque onglet
  findById(tenantId: string, id: string): Promise<Ticket | undefined>;
  create(ticket: NewTicket): Promise<Ticket>; // 9.1b
  close(tenantId: string, id: string, closing: TicketClosing): Promise<Ticket | undefined>; // 9.1c
}

interface TicketRow {
  id: string;
  tenant_id: string;
  customer_id: string | null;
  requester_email: string | null;
  subject: string;
  body: string;
  status: TicketStatus;
  priority: TicketPriority | null;
  created_at: Date;
  resolution: string | null;
  closed_at: Date | null;
}

const COLUMNS =
  "id, tenant_id, customer_id, requester_email, subject, body, status, priority, created_at, resolution, closed_at";

function toTicket(row: TicketRow): Ticket {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ...(row.customer_id && { customerId: row.customer_id }), // vide en base = champ absent
    ...(row.requester_email && { requesterEmail: row.requester_email }),
    subject: row.subject,
    body: row.body,
    status: row.status,
    priority: row.priority,
    createdAt: row.created_at.toISOString(),
    ...(row.resolution && { resolution: row.resolution }),
    ...(row.closed_at && { closedAt: row.closed_at.toISOString() }),
  };
}

// 9.1a : les tickets dans PostgreSQL. Le même contrat que la version en mémoire : le service n'a pas changé d'une ligne.
export class PgTicketRepository implements TicketRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async list(tenantId: string, { filter, limit, offset }: TicketListQuery): Promise<Ticket[]> {
    const { rows } = await this.db.query<TicketRow>(
      `SELECT ${COLUMNS} FROM tickets
       WHERE tenant_id = $1 AND ($2 = 'all' OR (status = 'closed') = ($2 = 'closed'))
       ORDER BY created_at DESC, id DESC -- à date égale, l'id départage : un ticket n'est jamais sur deux pages
       LIMIT $3 OFFSET $4`,
      [tenantId, filter, limit, offset],
    );
    return rows.map(toTicket);
  }

  // Les trois nombres en une seule lecture.
  async count(tenantId: string): Promise<Record<TicketFilter, number>> {
    const { rows } = await this.db.query<Record<TicketFilter, number>>(
      `SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
              count(*) FILTER (WHERE status = 'closed')::int AS closed,
              count(*)::int AS "all"
       FROM tickets WHERE tenant_id = $1`,
      [tenantId],
    );
    return rows[0]!; // un count rend toujours une ligne
  }

  // Le client est DANS la requête : le ticket d'un autre client est introuvable, comme s'il n'existait pas.
  async findById(tenantId: string, id: string): Promise<Ticket | undefined> {
    const { rows } = await this.db.query<TicketRow>(`SELECT ${COLUMNS} FROM tickets WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return rows[0] && toTicket(rows[0]);
  }

  // 9.1b : le numéro, la date et le statut viennent de la base (DEFAULT). RETURNING les rend dans le même aller-retour.
  async create({ tenantId, customerId, requesterEmail, subject, body }: NewTicket): Promise<Ticket> {
    const { rows } = await this.db.query<TicketRow>(
      `INSERT INTO tickets (tenant_id, customer_id, requester_email, subject, body)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [tenantId, customerId ?? null, requesterEmail ?? null, subject, body],
    );
    return toTicket(rows[0]!);
  }

  // 9.1c : undefined = introuvable, ou DÉJÀ clos. La condition est dans l'UPDATE : si deux personnes cliquent
  // en même temps, une seule gagne, et la première solution n'est jamais écrasée.
  async close(tenantId: string, id: string, { resolution, closedBy }: TicketClosing): Promise<Ticket | undefined> {
    const { rows } = await this.db.query<TicketRow>(
      `UPDATE tickets SET status = 'closed', resolution = $3, closed_by = $4, closed_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status <> 'closed' RETURNING ${COLUMNS}`,
      [tenantId, id, resolution, closedBy],
    );
    return rows[0] && toTicket(rows[0]);
  }
}

// En mémoire : pour les tests seulement, depuis la 9.1a.
export class InMemoryTicketRepository implements TicketRepository {
  private readonly tickets = new Map<string, Ticket>();
  constructor(seed: Ticket[] = []) { for (const t of seed) this.tickets.set(t.id, t); }

  async list(tenantId: string, { filter, limit, offset }: TicketListQuery): Promise<Ticket[]> {
    return this.matching(tenantId, filter)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1))
      .slice(offset, offset + limit);
  }

  async count(tenantId: string): Promise<Record<TicketFilter, number>> {
    const size = (filter: TicketFilter) => this.matching(tenantId, filter).length;
    return { open: size("open"), closed: size("closed"), all: size("all") };
  }

  private matching(tenantId: string, filter: TicketFilter): Ticket[] {
    return [...this.tickets.values()].filter(
      (t) => t.tenantId === tenantId && (filter === "all" || (t.status === "closed") === (filter === "closed")),
    );
  }

  async create(ticket: NewTicket): Promise<Ticket> {
    const created: Ticket = { ...ticket, id: `T-${1001 + this.tickets.size}`, status: "open", priority: null, createdAt: new Date().toISOString() };
    this.tickets.set(created.id, created);
    return created;
  }

  async close(tenantId: string, id: string, { resolution }: TicketClosing): Promise<Ticket | undefined> {
    const ticket = await this.findById(tenantId, id);
    if (!ticket || ticket.status === "closed") return undefined;
    const closed: Ticket = { ...ticket, status: "closed", resolution, closedAt: new Date().toISOString() };
    this.tickets.set(id, closed);
    return closed;
  }

  async findById(tenantId: string, id: string) { const t = this.tickets.get(id); return t?.tenantId === tenantId ? t : undefined; }
}