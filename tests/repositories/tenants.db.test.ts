import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgTenantRepository } from "../../src/repositories/tenant-repository.js";
import { PgUserRepository } from "../../src/repositories/user-repository.js";

// 8.3a : les clients dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("clients (8.3a)", () => {
  let pool: pg.Pool;
  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(() => pool.end());

  it("donne le nom affiché, ou l'identifiant si le client est inconnu", async () => {
    const tenants = new PgTenantRepository(pool);
    expect(await tenants.nameOf("factura")).toBe("Factura");
    expect(await tenants.nameOf("inconnu")).toBe("inconnu");
  });

  it("8.3b : liste les clients avec leurs dépenses, sans l'équipe DeskMind", async () => {
    const rows = await new PgTenantRepository(pool).currentMonthByTenant();
    expect(rows.map((r) => r.tenantId)).toEqual(expect.arrayContaining(["factura", "stocky"]));
    expect(rows.map((r) => r.tenantId)).not.toContain("deskmind");
  });

  it("8.3b : la base refuse un opérateur chez un client, et un admin dans l'équipe DeskMind", async () => {
    const users = new PgUserRepository(pool);
    const email = `x-${randomUUID()}@test.fr`;
    await expect(users.invite({ email, tenantId: "factura", role: "operator" })).rejects.toMatchObject({ code: "23514" });
    await expect(users.invite({ email, tenantId: "deskmind", role: "admin" })).rejects.toMatchObject({ code: "23514" });
  });

  it("la base refuse d'inviter quelqu'un chez un client qui n'existe pas", async () => {
    const invite = new PgUserRepository(pool).invite({ email: `x-${randomUUID()}@test.fr`, tenantId: "factra", role: "agent" });
    await expect(invite).rejects.toMatchObject({ code: "23503" });
  });
});