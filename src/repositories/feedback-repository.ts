import type pg from "pg";
import { type Feedback, type KeysetPage, type KeysetQuery, type StoredExchange, toPage } from "./conversation-repository.js";

// 5.9d-3 : un 👎 vu par l'admin. PAS de nom d'utilisateur : pour réparer une réponse, on n'a pas besoin de savoir qui l'a signalée.
export interface FlaggedAnswer extends Omit<StoredExchange, "feedback" | "createdAt"> {
  understoodAs: string | null;
  reason: Feedback["reason"];
  comment: string | null;
  ratedAt: string; // ISO
}

export interface FeedbackRepository {
  listToReview(tenantId: string, query: KeysetQuery): Promise<KeysetPage<FlaggedAnswer>>;
  markReviewed(exchangeId: string, tenantId: string): Promise<boolean>; // false = introuvable dans ce tenant
}

// À part de ConversationRepository, où tout est filtré par PROPRIÉTAIRE. Ici, le filtre est le TENANT : on ne mélange pas les deux règles.
export class PgFeedbackRepository implements FeedbackRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async listToReview(tenantId: string, { limit, after }: KeysetQuery): Promise<KeysetPage<FlaggedAnswer>> {
    const { rows } = await this.db.query<Omit<FlaggedAnswer, "understoodAs" | "ratedAt"> & { understood_as: string | null; rated_at: Date; sort_key: string }>(
      `SELECT e.id, e.question, e.understood_as, e.scope, e.answered, e.answer, e.citations,
              f.reason, f.comment, f.rated_at, f.rated_at::text AS sort_key
         FROM exchange_feedback f
         JOIN conversation_exchanges e ON e.id = f.exchange_id
         JOIN conversations c ON c.id = e.conversation_id
        WHERE f.rating = 'down' AND f.reviewed_at IS NULL
          AND c.tenant_id = $1
          AND ($2::timestamptz IS NULL OR (f.rated_at, f.exchange_id) < ($2::timestamptz, $3::uuid))
        ORDER BY f.rated_at DESC, f.exchange_id DESC
        LIMIT $4`,
      [tenantId, after?.sortKey ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows, limit, ({ understood_as, rated_at, sort_key: _sortKey, ...answer }) => ({
      ...answer,
      understoodAs: understood_as,
      ratedAt: rated_at.toISOString(),
    }));
  }

  // Deux clics = le même résultat : COALESCE garde la première date.
  async markReviewed(exchangeId: string, tenantId: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE exchange_feedback f SET reviewed_at = COALESCE(f.reviewed_at, now())
         FROM conversation_exchanges e, conversations c
        WHERE f.exchange_id = e.id AND e.conversation_id = c.id
          AND e.id = $1 AND c.tenant_id = $2 AND f.rating = 'down'`,
      [exchangeId, tenantId],
    );
    return rowCount === 1;
  }
}