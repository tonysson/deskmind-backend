import type pg from "pg";
import type { PageKey } from "../types/page.js";
import type { NewTicket, Ticket, TicketPriority, TicketStatus } from "../types/ticket.js";

// 5.2d-3 : une page de tickets, des plus récents aux plus anciens. Dans un seul sens (« Charger plus ») :
// la barre latérale est un fil qu'on déroule, pas un tableau qu'on feuillette.
export interface TicketPage {
  items: Ticket[];
  nextKey: PageKey | null; // null = plus rien à charger
  total: number; // le nombre affiché à côté du titre « Tickets »
}

export interface TicketClosing {
  resolution: string;
  closedBy: string;
}

export interface TicketRepository {
  listPage(tenantId: string, query: { limit: number; after: PageKey | null }): Promise<TicketPage>;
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
  sort_key: string;
}

const COLUMNS =
  "id, tenant_id, customer_id, requester_email, subject, body, status, priority, created_at, resolution, closed_at, created_at::text AS sort_key";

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

  async listPage(tenantId: string, { limit, after }: { limit: number; after: PageKey | null }): Promise<TicketPage> {
    const [page, count] = await Promise.all([
      this.db.query<TicketRow>(
        `SELECT ${COLUMNS} FROM tickets
         WHERE tenant_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::text))
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [tenantId, after?.sortKey ?? null, after?.id ?? null, limit + 1], // une de plus, pour savoir s'il en reste
      ),
      this.db.query<{ total: number }>("SELECT count(*)::int AS total FROM tickets WHERE tenant_id = $1", [tenantId]),
    ]);
    const rows = page.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(toTicket),
      nextKey: page.rows.length > limit && last ? { sortKey: last.sort_key, id: last.id } : null,
      total: count.rows[0]?.total ?? 0,
    };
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