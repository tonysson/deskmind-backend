import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgMemberRepository } from "../../src/repositories/member-repository.js";
import { PgSessionRepository } from "../../src/repositories/session-repository.js";
import { PgUserRepository } from "../../src/repositories/user-repository.js";

// 8.5g : les personnes d'un client dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("personnes d'un client (8.5g)", () => {
  const run = randomUUID();
  const tenantId = `t-${run}`; // un client rien que pour ce test
  let pool: pg.Pool;
  let members: PgMemberRepository;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    members = new PgMemberRepository(pool);
    await pool.query("INSERT INTO tenants (id, name) VALUES ($1, 'Essai')", [tenantId]);
  });
  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.end();
  });

  it("connaît les clients, sauf l'équipe DeskMind", async () => {
    expect(await members.tenantName(tenantId)).toBe("Essai");
    expect(await members.tenantName("deskmind")).toBeNull();
    expect(await members.tenantName("inconnu")).toBeNull();
  });

  it("pagine sans oubli ni doublon, et refuse une adresse déjà prise (même en majuscules)", async () => {
    for (const n of [1, 2, 3]) await members.add({ email: `p${n}-${run}@test.fr`, tenantId, role: "agent" });
    expect(await members.add({ email: `P1-${run}@TEST.fr`, tenantId: "factura", role: "admin" })).toBeNull();

    const first = await members.listPage(tenantId, { limit: 2, after: null });
    const second = await members.listPage(tenantId, { limit: 2, after: first.nextKey });
    expect(first.total).toBe(3);
    expect(second.nextKey).toBeNull();
    expect([...first.items, ...second.items].map((m) => m.email)).toEqual([3, 2, 1].map((n) => `p${n}-${run}@test.fr`));
  });

  it("retirer une personne ferme aussitôt sa session", async () => {
    const zoe = (await members.add({ email: `zoe-${run}@test.fr`, tenantId, role: "admin" }))!;
    expect(zoe.connected).toBe(false);
    await new PgUserRepository(pool).findForLogin({ subject: `z-${run}`, email: zoe.email, emailVerified: true });
    const sessions = new PgSessionRepository(pool);
    await sessions.create(`h-${run}`, zoe.id, 60);
    expect((await members.listPage(tenantId, { limit: 1, after: null })).items[0]).toMatchObject({ id: zoe.id, connected: true });

    expect(await members.remove("factura", zoe.id)).toBe(false);
    expect(await members.remove(tenantId, zoe.id)).toBe(true);
    expect(await sessions.findUser(`h-${run}`)).toBeNull();
  });
});