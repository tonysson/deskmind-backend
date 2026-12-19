import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { INDEX_DOCUMENT_QUEUE, PgBossIndexingQueue } from "../../src/jobs/indexing-queue.js";

const databaseUrl = process.env.DATABASE_URL;

// Test d'INTÉGRATION avec un vrai pg-boss. Schéma À PART ("pgboss_test") : si ton worker de dev tourne,
// il ne viendra pas voler les tâches du test (et le test ne touche pas à sa file).
describe.skipIf(!databaseUrl)("PgBossIndexingQueue (PostgreSQL réel)", () => {
  let boss: PgBoss;
  let queue: PgBossIndexingQueue;

  beforeAll(async () => {
    boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss_test", max: 2 });
    boss.on("error", () => {});
    await boss.start();
    queue = await PgBossIndexingQueue.create(boss);
  });
  afterAll(async () => {
    await boss.stop({ graceful: false });
  });
  beforeEach(async () => {
    await boss.deleteAllJobs(INDEX_DOCUMENT_QUEUE);
  });

  const waiting = async () =>
    (await boss.findJobs<{ documentId: string }>(INDEX_DOCUMENT_QUEUE)).filter((j) => j.state === "created");

  it("importer 3 fois le même document ne crée qu'UNE tâche en attente", async () => {
    await queue.enqueue("factura/tarifs");
    await queue.enqueue("factura/tarifs");
    await queue.enqueue("factura/tarifs");

    expect((await waiting()).map((j) => j.data.documentId)).toEqual(["factura/tarifs"]);
  });

  it("deux documents différents = deux tâches", async () => {
    await queue.enqueue("factura/tarifs");
    await queue.enqueue("factura/cgv");

    expect((await waiting()).map((j) => j.data.documentId).sort()).toEqual(["factura/cgv", "factura/tarifs"]);
  });
});