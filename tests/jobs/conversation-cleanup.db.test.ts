import { PgBoss } from "pg-boss";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CLEAN_CONVERSATIONS_QUEUE, startConversationCleanup } from "../../src/jobs/conversation-cleanup.js";

const databaseUrl = process.env.DATABASE_URL;

// Vrai pg-boss, schéma à part (comme indexing-queue.db.test.ts), et un FAUX dépôt : ce test ne supprime rien.
describe.skipIf(!databaseUrl)("ménage des conversations (pg-boss réel)", () => {
  let boss: PgBoss;
  beforeAll(async () => {
    boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss_test", max: 2 });
    boss.on("error", () => {});
    await boss.start();
  });
  afterAll(async () => {
    await boss.unschedule(CLEAN_CONVERSATIONS_QUEUE);
    await boss.stop({ graceful: false });
  });

  it("planifié à 3 h (Paris), même après 2 démarrages ; la tâche supprime avec la durée réglée", async () => {
    const deleteInactive = vi.fn(async () => 2);
    const start = () => startConversationCleanup(boss, { deleteInactive }, pino({ level: "silent" }), { retentionDays: 60 });
    await start();
    await start(); // un redémarrage ne crée pas un 2e horaire

    const schedules = await boss.getSchedules(CLEAN_CONVERSATIONS_QUEUE);
    expect(schedules).toMatchObject([{ cron: "0 3 * * *", timezone: "Europe/Paris" }]);

    await boss.send(CLEAN_CONVERSATIONS_QUEUE, null);
    await vi.waitFor(() => expect(deleteInactive).toHaveBeenCalledWith(60), { timeout: 10_000 });
  }, 15_000);
});