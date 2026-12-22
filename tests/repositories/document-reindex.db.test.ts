import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgKnowledgeDocumentRepository } from "../../src/repositories/knowledge-document-repository.js";

// 5.7f : quels documents le script kb:reindex reprend (PostgreSQL réel, npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("listForReindex (5.7f)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgKnowledgeDocumentRepository;

  async function insert(id: string, tenant: string, status: string, origin: string, published: boolean) {
    await client.query(
      `INSERT INTO knowledge_documents (id, tenant_id, filename, content_type, content, content_hash, status, uploaded_by, origin, published_by, published_at)
       VALUES ($1, $2, 'doc.md', 'text/markdown', '', 'h', $3, 'admin-1', $4, $5, $6)`,
      [id, tenant, status, origin, published ? "admin-2" : null, published ? new Date() : null],
    );
  }

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
    await client.query("DELETE FROM knowledge_documents");
    await insert("factura/depot", "factura", "indexed", "repository", false);
    await insert("factura/import-publie", "factura", "indexed", "upload", true);
    await insert("factura/import-a-relire", "factura", "indexed", "upload", false);
    await insert("factura/refuse", "factura", "rejected", "upload", false);
    await insert("factura/en-file", "factura", "queued", "repository", false);
    await insert("stocky/depot", "stocky", "indexed", "repository", false);
    repo = new PgKnowledgeDocumentRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("reprend les documents indexés ET validés (dépôt ou publiés) ; met de côté les imports à relire", async () => {
    expect(await repo.listForReindex()).toEqual({
      reindexable: ["factura/depot", "factura/import-publie", "stocky/depot"],
      awaitingReview: ["factura/import-a-relire"],
    });
  });

  it("--tenant limite à un tenant", async () => {
    expect((await repo.listForReindex("stocky")).reindexable).toEqual(["stocky/depot"]);
  });
});