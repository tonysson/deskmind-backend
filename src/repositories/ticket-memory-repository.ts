import type pg from "pg";
import { toSql } from "pgvector/pg";

// Le problème d'un ticket clos, à transformer en vecteur.
export interface TicketProblem {
  ticketId: string;
  subject: string;
  body: string;
}

export interface SimilarTicket extends TicketProblem {
  resolution: string;
  closedAt: string; // une vieille solution peut être périmée : la date voyage avec elle
  score: number; // similarité cosinus : plus c'est haut, plus ça se ressemble
}

export interface TicketMemoryRepository {
  listMissing(embeddingModel: string, limit: number): Promise<TicketProblem[]>;
  save(embeddingModel: string, rows: { ticketId: string; embedding: number[] }[]): Promise<void>;
  search(
    tenantId: string,
    embeddingModel: string,
    vector: number[],
    options: { limit: number; excludeTicketId?: string | undefined },
  ): Promise<SimilarTicket[]>;
}

export class PgTicketMemoryRepository implements TicketMemoryRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // Les tickets clos sans vecteur, ou avec le vecteur d'un ANCIEN modèle. Tous les clients : c'est une tâche du worker.
  async listMissing(embeddingModel: string, limit: number): Promise<TicketProblem[]> {
    const { rows } = await this.db.query<TicketProblem>(
      `SELECT t.id AS "ticketId", t.subject, t.body
         FROM tickets t LEFT JOIN ticket_memory m ON m.ticket_id = t.id AND m.embedding_model = $1
        WHERE t.status = 'closed' AND m.ticket_id IS NULL
        ORDER BY t.closed_at, t.id
        LIMIT $2`,
      [embeddingModel, limit],
    );
    return rows;
  }

  // ON CONFLICT : si deux workers passent en même temps, le deuxième réécrit la même chose. Aucune erreur.
  async save(embeddingModel: string, rows: { ticketId: string; embedding: number[] }[]): Promise<void> {
    await this.db.query(
      `INSERT INTO ticket_memory (ticket_id, embedding, embedding_model)
       SELECT id, embedding::vector, $3 FROM unnest($1::text[], $2::text[]) AS r (id, embedding)
       ON CONFLICT (ticket_id) DO UPDATE
         SET embedding = EXCLUDED.embedding, embedding_model = EXCLUDED.embedding_model, created_at = now()`,
      [rows.map((r) => r.ticketId), rows.map((r) => toSql(r.embedding) as string), embeddingModel],
    );
  }

  async search(
    tenantId: string,
    embeddingModel: string,
    vector: number[],
    { limit, excludeTicketId }: { limit: number; excludeTicketId?: string | undefined },
  ): Promise<SimilarTicket[]> {
    const { rows } = await this.db.query<Omit<SimilarTicket, "closedAt"> & { closedAt: Date }>(
      `SELECT t.id AS "ticketId", t.subject, t.body, t.resolution, t.closed_at AS "closedAt",
              1 - (m.embedding <=> $1::vector) AS score
         FROM ticket_memory m JOIN tickets t ON t.id = m.ticket_id
        WHERE t.tenant_id = $2                 -- la sécurité d'abord, dans la même requête
          AND t.status = 'closed'
          AND m.embedding_model = $3
          AND t.id IS DISTINCT FROM $4         -- un ticket se ressemble toujours à lui-même
        ORDER BY m.embedding <=> $1::vector    -- du plus proche au plus loin
        LIMIT $5`,
      [toSql(vector), tenantId, embeddingModel, excludeTicketId ?? null, limit],
    );
    return rows.map((row) => ({ ...row, closedAt: row.closedAt.toISOString() }));
  }
}