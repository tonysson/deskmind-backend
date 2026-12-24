import type pg from "pg";
import type { PageKey } from "../types/page.js";

// À qui appartient une conversation. Toujours les DEUX : deux tenants peuvent avoir un « agent-1 ».
export interface ConversationOwner {
  tenantId: string;
  userId: string;
}

export interface NewExchange {
  id: string;
  conversationId: string; // nouvelle ou existante : append crée la conversation si besoin
  title: string; // sert seulement si la conversation est créée
  question: string;
  understoodAs: string | null; // 5.9d-3 : la question complétée (5.9b), pour celui qui relira. null = rien à compléter
  scope: "all" | "public";
  answered: boolean;
  answer: string;
  citations: unknown; // rangé tel quel en jsonb : ce fichier ne connaît pas /ask
  model: string | null;
}

export interface ConversationRepository {
  belongsTo(conversationId: string, owner: ConversationOwner): Promise<boolean>;
  append(owner: ConversationOwner, exchange: NewExchange): Promise<void>;
  recent(conversationId: string, options: RecentOptions): Promise<PastExchange[]>;
  listByOwner(owner: ConversationOwner, query: KeysetQuery): Promise<KeysetPage<ConversationSummary>>;
  listExchanges(conversationId: string, query: KeysetQuery): Promise<KeysetPage<StoredExchange>>;
  delete(conversationId: string, owner: ConversationOwner): Promise<boolean>; // false = rien à supprimer
  saveFeedback(target: ExchangeRef, owner: ConversationOwner, feedback: Feedback): Promise<boolean>; // false = pas à lui
  deleteFeedback(target: ExchangeRef, owner: ConversationOwner): Promise<void>;
}

// 5.9d : l'avis sur une réponse. Chaque raison mène à une réparation différente (voir la fiche de l'étape).
export const FEEDBACK_REASONS = ["incorrect", "incomplete", "off_topic", "outdated"] as const;
export interface Feedback {
  rating: "up" | "down";
  reason: (typeof FEEDBACK_REASONS)[number] | null;
  comment: string | null;
}

export interface ExchangeRef {
  conversationId: string;
  exchangeId: string;
}

// 5.9c : une ligne de la liste « mes conversations ».
export interface ConversationSummary {
  id: string;
  title: string;
  lastMessageAt: string; // ISO
}

// 5.9c : un échange relu à l'écran.
export interface StoredExchange {
  id: string;
  question: string;
  scope: "all" | "public";
  answered: boolean;
  answer: string;
  citations: unknown;
  feedback: Feedback | null; // 5.9d : pour réafficher le 👍 / 👎 déjà donné
  createdAt: string; // ISO
}

export interface KeysetQuery {
  limit: number;
  after: PageKey | null; // null = première page
}

export interface KeysetPage<T> {
  items: T[];
  nextKey: PageKey | null; // null = dernière page
}

// 5.9b : ce qu'on relit pour comprendre une question de suivi.
export interface PastExchange {
  question: string;
  answer: string;
}

export interface RecentOptions {
  scope: "all" | "public"; // celui de la NOUVELLE question
  limit: number;
}

export class PgConversationRepository implements ConversationRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async belongsTo(conversationId: string, { tenantId, userId }: ConversationOwner): Promise<boolean> {
    const { rowCount } = await this.db.query(
      "SELECT 1 FROM conversations WHERE id = $1 AND tenant_id = $2 AND user_id = $3",
      [conversationId, tenantId, userId],
    );
    return rowCount === 1;
  }

  // UNE requête pour la conversation ET l'échange : soit les deux sont écrits, soit aucun.
  // Le WHERE du DO UPDATE est un filet : même si le code oubliait belongsTo, on n'écrit pas chez quelqu'un d'autre.
  async append({ tenantId, userId }: ConversationOwner, e: NewExchange): Promise<void> {
    const { rowCount } = await this.db.query(
      `WITH conversation AS (
         INSERT INTO conversations (id, tenant_id, user_id, title) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET last_message_at = now()
          WHERE conversations.tenant_id = EXCLUDED.tenant_id AND conversations.user_id = EXCLUDED.user_id
         RETURNING id
       )
       INSERT INTO conversation_exchanges (id, conversation_id, question, scope, answered, answer, citations, model, understood_as)
       SELECT $5, id, $6, $7, $8, $9, $10, $11, $12 FROM conversation`,
      [e.conversationId, tenantId, userId, e.title, e.id, e.question, e.scope, e.answered, e.answer, JSON.stringify(e.citations), e.model, e.understoodAs],
    );
    if (rowCount !== 1) throw new Error("Cette conversation appartient à un autre utilisateur");
  }

  // 5.9b : les derniers échanges, du plus ancien au plus récent (l'ordre de lecture).
  // Question « public » (réponse à transmettre au client) → on ne relit QUE des échanges publics : une réponse
  // tirée d'un document interne ne doit pas revenir par l'historique.
  async recent(conversationId: string, { scope, limit }: RecentOptions): Promise<PastExchange[]> {
    const { rows } = await this.db.query<PastExchange>(
      `SELECT question, answer FROM conversation_exchanges
        WHERE conversation_id = $1 AND ($2 = 'all' OR scope = 'public')
        ORDER BY created_at DESC
        LIMIT $3`,
      [conversationId, scope, limit],
    );
    return rows.reverse();
  }

  // 5.9c : l'index conversations_user_idx (5.9a) est dans CET ordre : PostgreSQL lit 21 lignes, pas toute la table.
  async listByOwner({ tenantId, userId }: ConversationOwner, { limit, after }: KeysetQuery): Promise<KeysetPage<ConversationSummary>> {
    const { rows } = await this.db.query<{ id: string; title: string; last_message_at: Date; sort_key: string }>(
      `SELECT id, title, last_message_at, last_message_at::text AS sort_key
         FROM conversations
        WHERE tenant_id = $1 AND user_id = $2
          AND ($3::timestamptz IS NULL OR (last_message_at, id) < ($3::timestamptz, $4::uuid))
        ORDER BY last_message_at DESC, id DESC
        LIMIT $5`,
      [tenantId, userId, after?.sortKey ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows, limit, (r) => ({ id: r.id, title: r.title, lastMessageAt: r.last_message_at.toISOString() }));
  }

  // Ne vérifie PAS à qui est la conversation : le service appelle belongsTo avant.
  async listExchanges(conversationId: string, { limit, after }: KeysetQuery): Promise<KeysetPage<StoredExchange>> {
    const { rows } = await this.db.query<Omit<StoredExchange, "createdAt"> & { created_at: Date; sort_key: string }>(
      `SELECT id, question, scope, answered, answer, citations, created_at, created_at::text AS sort_key,
              CASE WHEN rating IS NOT NULL THEN json_build_object('rating', rating, 'reason', reason, 'comment', comment) END AS feedback
         FROM conversation_exchanges
         LEFT JOIN exchange_feedback ON exchange_id = id
        WHERE conversation_id = $1
          AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [conversationId, after?.sortKey ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows, limit, ({ created_at, sort_key: _sortKey, ...exchange }) => ({ ...exchange, createdAt: created_at.toISOString() }));
  }

  // 5.9c-4 : une vraie suppression, pas une colonne « deleted ». Les échanges partent avec (ON DELETE CASCADE).
  // Le propriétaire est DANS le WHERE : vérifier et supprimer sont un seul geste.
  async delete(conversationId: string, { tenantId, userId }: ConversationOwner): Promise<boolean> {
    const { rowCount } = await this.db.query(
      "DELETE FROM conversations WHERE id = $1 AND tenant_id = $2 AND user_id = $3",
      [conversationId, tenantId, userId],
    );
    return rowCount === 1;
  }

  // 5.9d : on ne note qu'une réponse de SA conversation. INSERT … SELECT : si la jointure ne trouve rien, rien n'est écrit.
  // Changer d'avis remplace l'ancien : envoyer deux fois la même chose donne le même résultat.
  // reviewed_at = NULL (5.9d-3) : un avis modifié est à relire, même si l'admin avait traité le précédent.
  async saveFeedback({ conversationId, exchangeId }: ExchangeRef, { tenantId, userId }: ConversationOwner, f: Feedback): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `INSERT INTO exchange_feedback (exchange_id, rating, reason, comment)
       SELECT e.id, $5, $6, $7
         FROM conversation_exchanges e
         JOIN conversations c ON c.id = e.conversation_id
        WHERE e.id = $1 AND c.id = $2 AND c.tenant_id = $3 AND c.user_id = $4
       ON CONFLICT (exchange_id) DO UPDATE
         SET rating = EXCLUDED.rating, reason = EXCLUDED.reason, comment = EXCLUDED.comment, rated_at = now(),
             reviewed_at = NULL`,
      [exchangeId, conversationId, tenantId, userId, f.rating, f.reason, f.comment],
    );
    return rowCount === 1;
  }

  async deleteFeedback({ conversationId, exchangeId }: ExchangeRef, { tenantId, userId }: ConversationOwner): Promise<void> {
    await this.db.query(
      `DELETE FROM exchange_feedback f
        USING conversation_exchanges e, conversations c
        WHERE f.exchange_id = e.id AND e.conversation_id = c.id
          AND e.id = $1 AND c.id = $2 AND c.tenant_id = $3 AND c.user_id = $4`,
      [exchangeId, conversationId, tenantId, userId],
    );
  }

  // 5.9a-2 : le ménage de nuit, tous tenants confondus. Les échanges partent avec (ON DELETE CASCADE).
  // On compte depuis le DERNIER message : une vieille conversation encore utilisée reste.
  async deleteInactive(days: number): Promise<number> {
    const { rowCount } = await this.db.query(
      "DELETE FROM conversations WHERE last_message_at < now() - make_interval(days => $1)",
      [days],
    );
    return rowCount ?? 0;
  }
}

// On a demandé UNE ligne de plus que la page : si elle est là, il y a une suite. Pas besoin de tout compter.
export function toPage<R extends { id: string; sort_key: string }, T>(rows: R[], limit: number, map: (row: R) => T): KeysetPage<T> {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(map),
    nextKey: rows.length > limit && last ? { sortKey: last.sort_key, id: last.id } : null,
  };
}