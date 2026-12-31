import type pg from "pg";
import type { AuthContext, Role } from "../auth/auth-context.js";

// Ce que le fournisseur d'identité (Auth0) affirme, une fois la connexion réussie.
export interface ProvenIdentity {
  subject: string; // l'identifiant stable chez lui : il ne change pas, même si l'e-mail change
  email: string | null;
  emailVerified: boolean;
}

export interface UserRepository {
  findForLogin(identity: ProvenIdentity): Promise<AuthContext | null>;
  invite(user: { email: string; tenantId: string; role: Role }): Promise<void>;
}

// Pour AFFICHER une personne : ses actions sont enregistrées avec son identifiant, l'écran montre son e-mail.
export interface UserDirectory {
  emailsOf(tenantId: string, userIds: string[]): Promise<Map<string, string>>; // identifiant → e-mail
}

// 8.2b : les personnes autorisées, avec leur client et leur rôle.
export class PgUserRepository implements UserRepository, UserDirectory {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // null = cette personne existe chez Auth0, mais personne ne l'a invitée dans DeskMind.
  async findForLogin({ subject, email, emailVerified }: ProvenIdentity): Promise<AuthContext | null> {
    const known = await this.db.query<AuthContext>(
      `SELECT id AS "userId", tenant_id AS "tenantId", role FROM users WHERE oidc_subject = $1`,
      [subject],
    );
    if (known.rows[0]) return known.rows[0];

    // Première connexion : on relie l'invitation (un e-mail) au compte Auth0. Seulement si l'e-mail est VÉRIFIÉ :
    // sinon, il suffirait de créer un compte avec l'adresse d'Alice pour prendre sa place.
    if (!email || !emailVerified) return null;
    const linked = await this.db.query<AuthContext>(
      `UPDATE users SET oidc_subject = $1 WHERE email = lower($2) AND oidc_subject IS NULL
       RETURNING id AS "userId", tenant_id AS "tenantId", role`,
      [subject, email],
    );
    return linked.rows[0] ?? null;
  }

  // Inviter deux fois la même adresse met à jour son client et son rôle.
  async invite({ email, tenantId, role }: { email: string; tenantId: string; role: Role }): Promise<void> {
    await this.db.query(
      `INSERT INTO users (email, tenant_id, role) VALUES (lower($1), $2, $3)
       ON CONFLICT (email) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, role = EXCLUDED.role`,
      [email, tenantId, role],
    );
  }

  // Une seule requête pour toute une page. Une personne retirée, ou d'un autre client, n'est pas dans le résultat.
  async emailsOf(tenantId: string, userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const { rows } = await this.db.query<{ id: string; email: string }>(
      "SELECT id, email FROM users WHERE tenant_id = $1 AND id = ANY($2::text[])",
      [tenantId, userIds],
    );
    return new Map(rows.map((r) => [r.id, r.email]));
  }
}