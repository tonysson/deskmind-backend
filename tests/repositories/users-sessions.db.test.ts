import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgSessionRepository } from "../../src/repositories/session-repository.js";
import { PgUserRepository } from "../../src/repositories/user-repository.js";

// 8.2b : utilisateurs et sessions dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("utilisateurs et sessions (8.2b)", () => {
  const run = randomUUID();
  const email = (name: string) => `${name}-${run}@test.fr`;
  let pool: pg.Pool;
  let users: PgUserRepository;
  let sessions: PgSessionRepository;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    users = new PgUserRepository(pool);
    sessions = new PgSessionRepository(pool);
  });
  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE email LIKE $1", [`%-${run}@test.fr`]); // les sessions partent avec
    await pool.end();
  });

  it("première connexion : l'invitation est reliée au compte, puis retrouvée même si l'e-mail change", async () => {
    await users.invite({ email: email("Alice"), tenantId: "factura", role: "admin" });
    const first = await users.findForLogin({ subject: `a-${run}`, email: email("ALICE"), emailVerified: true });
    expect(first).toMatchObject({ tenantId: "factura", role: "admin" });
    expect(await users.findForLogin({ subject: `a-${run}`, email: "nouvelle@adresse.fr", emailVerified: false })).toEqual(first);
  });

  it("refuse : non invité, e-mail non vérifié, invitation déjà reliée à un autre compte", async () => {
    await users.invite({ email: email("bob"), tenantId: "stocky", role: "agent" });
    expect(await users.findForLogin({ subject: `x-${run}`, email: email("inconnu"), emailVerified: true })).toBeNull();
    expect(await users.findForLogin({ subject: `b-${run}`, email: email("bob"), emailVerified: false })).toBeNull();
    expect(await users.findForLogin({ subject: `b-${run}`, email: email("bob"), emailVerified: true })).not.toBeNull();
    expect(await users.findForLogin({ subject: `voleur-${run}`, email: email("bob"), emailVerified: true })).toBeNull();
  });

  it("e-mails d'une page : ceux de CE client seulement, les inconnus sont absents", async () => {
    await users.invite({ email: email("dora"), tenantId: "factura", role: "agent" });
    await users.invite({ email: email("eric"), tenantId: "stocky", role: "agent" });
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM users WHERE email = ANY($1) ORDER BY email", [[email("dora"), email("eric")]]);
    const ids = rows.map((r) => r.id);

    expect(await users.emailsOf("factura", [...ids, "kb:import"])).toEqual(new Map([[ids[0], email("dora")]]));
  });

  it("session : un changement de rôle compte tout de suite ; expirée ou supprimée, elle ne vaut plus rien", async () => {
    await users.invite({ email: email("carl"), tenantId: "factura", role: "agent" });
    const carl = (await users.findForLogin({ subject: `c-${run}`, email: email("carl"), emailVerified: true }))!;
    await sessions.create(`h1-${run}`, carl.userId, 60);
    expect(await sessions.findUser(`h1-${run}`)).toEqual(carl);

    await users.invite({ email: email("carl"), tenantId: "factura", role: "team_lead" });
    expect((await sessions.findUser(`h1-${run}`))?.role).toBe("team_lead");

    await sessions.delete(`h1-${run}`);
    expect(await sessions.findUser(`h1-${run}`)).toBeNull();
    await sessions.create(`h2-${run}`, carl.userId, -1);
    expect(await sessions.findUser(`h2-${run}`)).toBeNull();
  });
});