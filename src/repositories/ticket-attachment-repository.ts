import type pg from "pg";
import type { ImageFacts } from "../types/image-facts.js";

// Sans les octets : une liste ne transporte pas les images elles-mêmes.
export interface TicketAttachment {
  id: string;
  width: number;
  height: number;
  createdAt: Date;
  facts: ImageFacts | null; // 9.2b : null = pas encore lue par l'IA
}

export interface NewAttachment {
  tenantId: string;
  ticketId: string;
  content: Buffer;
  width: number;
  height: number;
  uploadedBy: string;
}

export interface TicketAttachmentRepository {
  list(tenantId: string, ticketId: string): Promise<TicketAttachment[]>;
  content(tenantId: string, ticketId: string, id: string): Promise<Buffer | null>;
  add(attachment: NewAttachment): Promise<TicketAttachment>;
  saveFacts(tenantId: string, ticketId: string, id: string, facts: ImageFacts): Promise<void>; // 9.2b
}

const COLUMNS = `id, width, height, created_at AS "createdAt", facts`;

// 9.2a : les images des tickets. Le client est dans chaque requête : l'image d'un autre est introuvable.
export class PgTicketAttachmentRepository implements TicketAttachmentRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async list(tenantId: string, ticketId: string): Promise<TicketAttachment[]> {
    const { rows } = await this.db.query<TicketAttachment>(
      `SELECT ${COLUMNS} FROM ticket_attachments WHERE tenant_id = $1 AND ticket_id = $2 ORDER BY created_at, id`,
      [tenantId, ticketId],
    );
    return rows;
  }

  async content(tenantId: string, ticketId: string, id: string): Promise<Buffer | null> {
    const { rows } = await this.db.query<{ content: Buffer }>(
      "SELECT content FROM ticket_attachments WHERE tenant_id = $1 AND ticket_id = $2 AND id = $3",
      [tenantId, ticketId, id],
    );
    return rows[0]?.content ?? null;
  }

  async add({ tenantId, ticketId, content, width, height, uploadedBy }: NewAttachment): Promise<TicketAttachment> {
    const { rows } = await this.db.query<TicketAttachment>(
      `INSERT INTO ticket_attachments (tenant_id, ticket_id, content, width, height, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      [tenantId, ticketId, content, width, height, uploadedBy],
    );
    return rows[0]!;
  }

  async saveFacts(tenantId: string, ticketId: string, id: string, facts: ImageFacts): Promise<void> {
    await this.db.query("UPDATE ticket_attachments SET facts = $4 WHERE tenant_id = $1 AND ticket_id = $2 AND id = $3", [
      tenantId, ticketId, id, JSON.stringify(facts),
    ]);
  }
}