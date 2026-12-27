import type pg from "pg";
import type { AuthContext } from "../auth/auth-context.js";

export interface SessionRepository {
  create(tokenHash: string, userId: string, ttlSeconds: number): Promise<void>;
  findUser(tokenHash: string): Promise<AuthContext | null>;
  delete(tokenHash: string): Promise<void>;
}

// 8.2b : les sessions ouvertes. Elles sont en base, donc partagées par toutes les API, et supprimables à tout moment.
export class PgSessionRepository implements SessionRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  async create(tokenHash: string, userId: string, ttlSeconds: number): Promise<void> {
    await this.db.query("DELETE FROM sessions WHERE expires_at < now()"); // le ménage, à chaque connexion : pas besoin d'une tâche planifiée
    await this.db.query(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))",
      [tokenHash, userId, ttlSeconds],
    );
  }

  // Le client et le rôle sont relus dans users À CHAQUE requête : un changement de rôle compte tout de suite.
  async findUser(tokenHash: string): Promise<AuthContext | null> {
    const { rows } = await this.db.query<AuthContext>(
      `SELECT u.id AS "userId", u.tenant_id AS "tenantId", u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  async delete(tokenHash: string): Promise<void> {
    await this.db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  }
}