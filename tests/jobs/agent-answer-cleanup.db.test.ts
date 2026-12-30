import { randomUUID } from "node:crypto";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CLEAN_AGENT_ANSWERS_QUEUE, startAgentAnswerCleanup } from "../../src/jobs/agent-answer-cleanup.js";
import { PgAgentAnswerRepository } from "../../src/repositories/agent-answer-repository.js";

// 9.5b-3 (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("purge des réponses de l'agent (9.5b-3)", () => {
  let pool: pg.Pool;
  let boss: PgBoss;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl });
    boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss_test", max: 2 });
    boss.on("error", () => {});
    await boss.start();
  });
  afterAll(async () => {
    await boss.unschedule(CLEAN_AGENT_ANSWERS_QUEUE);
    await boss.stop({ graceful: false });
    await pool.end();
  });

  it("supprime la réponse de 31 jours et garde celle de 29 jours", async () => {
    const tenantId = `t-${randomUUID()}`;
    const ticketId = `x-${randomUUID()}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
      await client.query("INSERT INTO tenants (id, name) VALUES ($1, 'Essai')", [tenantId]);
      await client.query("INSERT INTO tickets (id, tenant_id, subject, body) VALUES ($1, $2, 's', 'b')", [ticketId, tenantId]);
      await client.query(
        `INSERT INTO agent_answers (tenant_id, ticket_id, answer, created_at)
         VALUES ($1, $2, 'vieille', now() - interval '31 days'), ($1, $2, 'récente', now() - interval '29 days')`,
        [tenantId, ticketId],
      );
      await new PgAgentAnswerRepository(client).deleteOlderThan(30);
      const { rows } = await client.query("SELECT answer FROM agent_answers WHERE tenant_id = $1", [tenantId]);
      expect(rows).toEqual([{ answer: "récente" }]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  // Un FAUX dépôt : ce test ne supprime rien.
  it("planifiée à 3 h 10 (Paris) ; la tâche supprime après 30 jours", async () => {
    const deleteOlderThan = vi.fn(async () => 2);
    await startAgentAnswerCleanup(boss, { deleteOlderThan }, pino({ level: "silent" }));
    expect(await boss.getSchedules(CLEAN_AGENT_ANSWERS_QUEUE)).toMatchObject([{ cron: "10 3 * * *", timezone: "Europe/Paris" }]);

    await boss.send(CLEAN_AGENT_ANSWERS_QUEUE, null);
    await vi.waitFor(() => expect(deleteOlderThan).toHaveBeenCalledWith(30), { timeout: 10_000 });
  }, 15_000);
});