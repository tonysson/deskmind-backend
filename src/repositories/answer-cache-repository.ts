import type pg from "pg";

// 5.8b : ranger et retrouver une réponse par sa clé. T = ce qu'on range : ce fichier ne connaît pas /ask.
export interface AnswerCacheRepository<T> {
  get(key: string): Promise<T | null>;
  put(key: string, tenantId: string, answer: T, ttlSeconds: number): Promise<void>;
}

export class PgAnswerCacheRepository<T> implements AnswerCacheRepository<T> {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async get(key: string): Promise<T | null> {
    const { rows } = await this.db.query<{ answer: T }>(
      "SELECT answer FROM answer_cache WHERE key = $1 AND expires_at > now()",
      [key],
    );
    return rows[0]?.answer ?? null;
  }

  async put(key: string, tenantId: string, answer: T, ttlSeconds: number): Promise<void> {
    // Le ménage se fait en rangeant : pas de tâche planifiée à surveiller, et l'index le rend très rapide.
    await this.db.query("DELETE FROM answer_cache WHERE expires_at <= now()");
    // Deux personnes posent la même question en même temps : les deux rangent, la dernière gagne.
    await this.db.query(
      `INSERT INTO answer_cache (key, tenant_id, answer, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4))
       ON CONFLICT (key) DO UPDATE SET answer = EXCLUDED.answer, created_at = now(), expires_at = EXCLUDED.expires_at`,
      [key, tenantId, JSON.stringify(answer), ttlSeconds],
    );
  }
}