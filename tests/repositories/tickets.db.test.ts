import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgTicketAttachmentRepository } from "../../src/repositories/ticket-attachment-repository.js";
import { PgTicketRepository } from "../../src/repositories/ticket-repository.js";

// 9.1a : les tickets dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("tickets (9.1a)", () => {
  const run = randomUUID();
  const tenantId = `t-${run}`; // un client rien que pour ce test
  let pool: pg.Pool;
  let tickets: PgTicketRepository;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    tickets = new PgTicketRepository(pool);
    await pool.query("INSERT INTO tenants (id, name) VALUES ($1, 'Essai')", [tenantId]);
    // Trois tickets, dont deux à la MÊME date : l'identifiant doit les départager.
    await pool.query(
      `INSERT INTO tickets (id, tenant_id, customer_id, subject, body, created_at) VALUES
         ('a-' || $2, $1, 'CUS-1', 'ancien', 'x', '2026-01-01T10:00:00.123456Z'),
         ('b-' || $2, $1, NULL, 'récent', 'x', '2026-01-02T10:00:00.123456Z'),
         ('c-' || $2, $1, NULL, 'récent aussi', 'x', '2026-01-02T10:00:00.123456Z')`,
      [tenantId, run],
    );
  });
  afterAll(async () => {
    await pool.query("DELETE FROM tickets WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.end();
  });

  it("pagine du plus récent au plus ancien, sans oubli ni doublon", async () => {
    const page = async (offset: number) => (await tickets.list(tenantId, { filter: "all", limit: 1, offset })).map((t) => t.id[0]);
    expect([await page(0), await page(1), await page(2), await page(3)]).toEqual([["c"], ["b"], ["a"], []]);
  });

  it("filtre par statut, et compte chaque onglet", async () => {
    const { id } = await tickets.create({ tenantId, subject: "à clore", body: "b" });
    const before = await tickets.count(tenantId);
    await tickets.close(tenantId, id, { resolution: "réglé", closedBy: "u" });
    const ids = async (filter: "open" | "closed") => (await tickets.list(tenantId, { filter, limit: 100, offset: 0 })).map((t) => t.id);
    expect(await tickets.count(tenantId)).toEqual({ open: before.open - 1, closed: before.closed + 1, all: before.all });
    expect(await ids("closed")).toContain(id);
    expect(await ids("open")).not.toContain(id);
  });

  it("rend un ticket à SON client seulement", async () => {
    expect(await tickets.findById(tenantId, `a-${run}`)).toEqual({
      id: `a-${run}`, tenantId, customerId: "CUS-1", subject: "ancien", body: "x", status: "open", priority: null,
      createdAt: "2026-01-01T10:00:00.123Z",
    });
    expect(await tickets.findById(tenantId, `b-${run}`)).not.toHaveProperty("customerId");
    expect(await tickets.findById("factura", `a-${run}`)).toBeUndefined();
  });

  it("9.1b : crée un ticket avec un numéro court, une date et le statut « open »", async () => {
    const first = await tickets.create({ tenantId, customerId: "CUS-2", requesterEmail: "zoe@test.fr", subject: "s", body: "b" });
    const second = await tickets.create({ tenantId, subject: "s", body: "b" });
    expect(first).toMatchObject({ id: expect.stringMatching(/^T-\d+$/), customerId: "CUS-2", requesterEmail: "zoe@test.fr", status: "open" });
    expect(second.id).not.toBe(first.id);
    expect(await tickets.findById(tenantId, first.id)).toEqual(first);
  });

  it("9.1c : deux clôtures en même temps, une seule gagne ; la base refuse un ticket clos sans solution", async () => {
    const { id } = await tickets.create({ tenantId, subject: "s", body: "b" });
    const results = await Promise.all(["A", "B"].map((resolution) => tickets.close(tenantId, id, { resolution, closedBy: "u" })));
    const winner = results.filter((r) => r !== undefined);
    expect(winner).toHaveLength(1);
    expect(await tickets.findById(tenantId, id)).toEqual(winner[0]);
    await expect(pool.query("UPDATE tickets SET status = 'closed' WHERE id = $1", [`a-${run}`])).rejects.toMatchObject({ code: "23514" });
  });

  it("9.2a : range une image et la rend à l'identique, à SON client seulement", async () => {
    const images = new PgTicketAttachmentRepository(pool);
    const { id: ticketId } = await tickets.create({ tenantId, subject: "s", body: "b" });
    const content = Buffer.from([0, 1, 2, 255]);
    const added = await images.add({ tenantId, ticketId, content, width: 10, height: 20, uploadedBy: "u" });
    expect(await images.list(tenantId, ticketId)).toEqual([added]);
    expect(await images.content(tenantId, ticketId, added.id)).toEqual(content);
    const facts = { description: "d", screen: null, errorMessage: "e", errorCode: null, references: ["F-1"] }; // 9.2b
    await images.saveFacts("factura", ticketId, added.id, { ...facts, description: "d'un autre client" });
    expect((await images.list(tenantId, ticketId))[0]!.facts).toBeNull();
    await images.saveFacts(tenantId, ticketId, added.id, facts);
    expect((await images.list(tenantId, ticketId))[0]!.facts).toEqual(facts);
    expect(await images.content("factura", ticketId, added.id)).toBeNull();
  });
});