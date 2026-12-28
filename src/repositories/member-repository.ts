import type pg from "pg";
import type { Role } from "../auth/auth-context.js";
import type { PageKey } from "../types/page.js";

export interface Member {
  id: string;
  email: string;
  role: Role;
  connected: boolean; // s'est déjà connecté au moins une fois
  invitedAt: Date;
}

export interface MemberPage {
  items: Member[];
  nextKey: PageKey | null;
  total: number;
}

export interface MemberRepository {
  tenantName(tenantId: string): Promise<string | null>;
  listPage(tenantId: string, query: { limit: number; after: PageKey | null }): Promise<MemberPage>;
  add(member: { email: string; tenantId: string; role: Role }): Promise<Member | null>;
  remove(tenantId: string, memberId: string): Promise<boolean>;
}

const COLUMNS = `id, email, role, (oidc_subject IS NOT NULL) AS connected, created_at AS "invitedAt"`;

// 8.5g : les personnes d'UN client, vues par l'équipe DeskMind. À part de UserRepository, qui sert à se connecter.
export class PgMemberRepository implements MemberRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // null = ce client n'existe pas. « deskmind » non plus : nous ne sommes pas notre propre client (8.3b).
  async tenantName(tenantId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ name: string }>("SELECT name FROM tenants WHERE id = $1 AND id <> 'deskmind'", [tenantId]);
    return rows[0]?.name ?? null;
  }

  // Les dernières invitées d'abord. Une ligne de plus que demandé, pour savoir s'il en reste.
  async listPage(tenantId: string, { limit, after }: { limit: number; after: PageKey | null }): Promise<MemberPage> {
    const [page, count] = await Promise.all([
      this.db.query<Member & { sortKey: string }>(
        `SELECT ${COLUMNS}, created_at::text AS "sortKey" FROM users
         WHERE tenant_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::text))
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [tenantId, after?.sortKey ?? null, after?.id ?? null, limit + 1],
      ),
      this.db.query<{ total: number }>("SELECT count(*)::int AS total FROM users WHERE tenant_id = $1", [tenantId]),
    ]);
    const rows = page.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(({ sortKey: _sortKey, ...member }) => member),
      nextKey: page.rows.length > limit && last ? { sortKey: last.sortKey, id: last.id } : null,
      total: count.rows[0]?.total ?? 0,
    };
  }

  // null = cette adresse est déjà utilisée. On ne la déplace JAMAIS d'un client à l'autre sans le dire,
  // contrairement à la commande user:invite, réservée à la mise en place.
  async add({ email, tenantId, role }: { email: string; tenantId: string; role: Role }): Promise<Member | null> {
    const { rows } = await this.db.query<Member>(
      `INSERT INTO users (email, tenant_id, role) VALUES (lower($1), $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING ${COLUMNS}`,
      [email, tenantId, role],
    );
    return rows[0] ?? null;
  }

  // Ses sessions partent avec (ON DELETE CASCADE, 8.2b) : la personne est déconnectée tout de suite.
  async remove(tenantId: string, memberId: string): Promise<boolean> {
    const { rowCount } = await this.db.query("DELETE FROM users WHERE id = $1 AND tenant_id = $2", [memberId, tenantId]);
    return rowCount === 1;
  }
}