import type pg from "pg";
import { type KeysetPage, type KeysetQuery, toPage } from "./conversation-repository.js";

export type AnswerRating = { rating: "up" } | { rating: "down"; comment?: string | undefined };

// 9.5b-5 : une réponse relue dans la base, avec son avis s'il y en a un.
export interface SavedAnswer {
  id: string;
  answer: string;
  rating: "up" | "down" | null;
  comment: string | null;
  createdAt: Date;
}

// 9.5c : une semaine de réponses. Des nombres seulement : ni texte, ni client, ni nom de la personne qui a noté.
export interface WeeklyQuality {
  week: string; // le lundi, « 2026-12-28 »
  answers: number; // toutes les réponses, notées ou non
  up: number;
  down: number;
}

// 9.5c-3 : une réponse notée 👎, à relire. PAS le nom de la personne : pour corriger l'agent, on n'en a pas besoin.
export interface FlaggedAgentAnswer {
  id: string;
  ticketId: string;
  subject: string; // le sujet du ticket
  answer: string;
  comment: string | null;
  ratedAt: Date;
}

export interface AgentAnswerRepository {
  save(tenantId: string, ticketId: string, answer: string): Promise<string>; // rend l'identifiant de la réponse
  rate(tenantId: string, ticketId: string, answerId: string, rating: AnswerRating): Promise<boolean>; // false = introuvable
  latest(tenantId: string, ticketId: string): Promise<SavedAnswer | null>; // 9.5b-5
  weeklyQuality(tenantId: string): Promise<WeeklyQuality[]>; // 9.5c : la semaine la plus récente d'abord
  listFlagged(tenantId: string, query: KeysetQuery): Promise<KeysetPage<FlaggedAgentAnswer>>; // 9.5c-3
}

// 9.5b : les réponses de l'agent et leur avis. Le client (tenant) est dans chaque requête : la réponse d'un autre est introuvable.
export class PgAgentAnswerRepository implements AgentAnswerRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async save(tenantId: string, ticketId: string, answer: string): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(
      "INSERT INTO agent_answers (tenant_id, ticket_id, answer) VALUES ($1, $2, $3) RETURNING id",
      [tenantId, ticketId, answer],
    );
    return rows[0]!.id;
  }

  // Changer d'avis remplace l'ancien : un 👍 après un 👎 efface aussi le commentaire.
  async rate(tenantId: string, ticketId: string, answerId: string, rating: AnswerRating): Promise<boolean> {
    const comment = rating.rating === "down" ? rating.comment || null : null;
    const { rowCount } = await this.db.query(
      `UPDATE agent_answers SET rating = $4, comment = $5, rated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND ticket_id = $3`,
      [answerId, tenantId, ticketId, rating.rating, comment],
    );
    return rowCount === 1;
  }

  // 9.5b-5 : la dernière réponse du ticket, pour la retrouver après un rechargement de la page.
  async latest(tenantId: string, ticketId: string): Promise<SavedAnswer | null> {
    const { rows } = await this.db.query<SavedAnswer>(
      `SELECT id, answer, rating, comment, created_at AS "createdAt" FROM agent_answers
        WHERE tenant_id = $1 AND ticket_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [tenantId, ticketId],
    );
    return rows[0] ?? null;
  }

  // 9.5c : la base compte, on ne rapporte pas les réponses ici. ::int : sinon, pg rend les count() sous forme de texte.
  // AT TIME ZONE : la semaine commence le lundi à minuit, heure de Paris.
  async weeklyQuality(tenantId: string): Promise<WeeklyQuality[]> {
    const { rows } = await this.db.query<WeeklyQuality>(
      `SELECT date_trunc('week', created_at AT TIME ZONE 'Europe/Paris')::date::text AS week,
              count(*)::int AS answers,
              count(*) FILTER (WHERE rating = 'up')::int AS up,
              count(*) FILTER (WHERE rating = 'down')::int AS down
         FROM agent_answers
        WHERE tenant_id = $1
        GROUP BY 1
        ORDER BY 1 DESC`,
      [tenantId],
    );
    return rows;
  }

  // 9.5c-3 : les 👎, le plus récent d'abord, page par page. La même pagination que les 👎 de /ask (5.9d-3).
  // rated_at::text : la date exacte sert de repère pour la page suivante (JavaScript perdrait les microsecondes).
  async listFlagged(tenantId: string, { limit, after }: KeysetQuery): Promise<KeysetPage<FlaggedAgentAnswer>> {
    const { rows } = await this.db.query<FlaggedAgentAnswer & { sort_key: string }>(
      `SELECT a.id, a.ticket_id AS "ticketId", t.subject, a.answer, a.comment, a.rated_at AS "ratedAt", a.rated_at::text AS sort_key
         FROM agent_answers a
         JOIN tickets t ON t.id = a.ticket_id
        WHERE a.tenant_id = $1 AND a.rating = 'down'
          AND ($2::timestamptz IS NULL OR (a.rated_at, a.id) < ($2::timestamptz, $3::uuid))
        ORDER BY a.rated_at DESC, a.id DESC
        LIMIT $4`,
      [tenantId, after?.sortKey ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows, limit, ({ sort_key: _sortKey, ...flagged }) => flagged);
  }

  // 9.5b-3 : la purge de nuit, tous clients confondus. Une vraie suppression : le texte ET l'avis partent.
  async deleteOlderThan(days: number): Promise<number> {
    const { rowCount } = await this.db.query("DELETE FROM agent_answers WHERE created_at < now() - make_interval(days => $1)", [days]);
    return rowCount ?? 0;
  }
}