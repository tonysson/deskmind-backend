import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgTicketMemoryRepository } from "../../src/repositories/ticket-memory-repository.js";

// 9.3a : la mémoire des tickets dans PostgreSQL. Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;
const vector = (x: number, y: number) => [x, y, ...new Array<number>(1534).fill(0)];

describe.skipIf(!databaseUrl)("mémoire des tickets (9.3a)", () => {
  const run = randomUUID();
  const mine = `t-${run}`;
  const other = `o-${run}`;
  const model = `m-${run}`; // un modèle rien que pour ce test
  const id = (name: string) => `${name}-${run}`;
  let pool: pg.Pool;
  let memory: PgTicketMemoryRepository;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    memory = new PgTicketMemoryRepository(pool);
    await pool.query("INSERT INTO tenants (id, name) VALUES ($1, 'Essai'), ($2, 'Autre')", [mine, other]);
    await pool.query(
      `INSERT INTO tickets (id, tenant_id, subject, body, status, resolution, closed_by, closed_at) VALUES
         ($3, $1, 'proche', 'x', 'closed', 'solution', 'u', now()),
         ($4, $1, 'loin', 'x', 'closed', 'solution', 'u', now()),
         ($5, $2, 'autre entreprise', 'x', 'closed', 'secret', 'u', now()),
         ($6, $1, 'ouvert', 'x', 'open', NULL, NULL, NULL)`,
      [mine, other, id("near"), id("far"), id("other"), id("open")],
    );
  });
  afterAll(async () => {
    await pool.query("DELETE FROM tickets WHERE tenant_id = ANY($1)", [[mine, other]]);
    await pool.query("DELETE FROM tenants WHERE id = ANY($1)", [[mine, other]]);
    await pool.end();
  });

  it("liste les clos sans vecteur, puis ne les rend plus ; un autre modèle les redemande", async () => {
    const missing = async (m: string) =>
      (await memory.listMissing(m, 10_000)).map((t) => t.ticketId).filter((t) => t.endsWith(run)).sort();
    expect(await missing(model)).toEqual([id("far"), id("near"), id("other")]); // pas le ticket ouvert

    await memory.save(model, [
      { ticketId: id("near"), embedding: vector(1, 0.1) },
      { ticketId: id("far"), embedding: vector(0.1, 1) },
      { ticketId: id("other"), embedding: vector(1, 0) }, // le plus proche de tous, mais chez quelqu'un d'autre
    ]);
    expect(await missing(model)).toEqual([]);
    expect(await missing(`${model}-2`)).toHaveLength(3);
  });

  it("rend les plus proches d'abord, jamais une autre entreprise, et sait exclure un ticket", async () => {
    const found = await memory.search(mine, model, vector(1, 0), { limit: 5 });
    expect(found.map((t) => t.ticketId)).toEqual([id("near"), id("far")]);
    expect(found[0]).toMatchObject({ resolution: "solution", closedAt: expect.any(String) });
    expect(found[0]!.score).toBeGreaterThan(0.99);

    const without = await memory.search(mine, model, vector(1, 0), { limit: 5, excludeTicketId: id("near") });
    expect(without.map((t) => t.ticketId)).toEqual([id("far")]);
    expect(await memory.search(mine, "autre-modele", vector(1, 0), { limit: 5 })).toEqual([]);
  });
});