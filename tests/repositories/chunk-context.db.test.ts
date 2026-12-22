import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgKnowledgeChunkRepository, type StoredChunk } from "../../src/repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

// 5.7e : le contexte en base (PostgreSQL réel, npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

function vec(axis: number): number[] {
  const v = new Array<number>(1536).fill(0);
  v[axis] = 1;
  return v;
}

function stored(id: string, axis: number, overrides: Partial<KnowledgeChunk> = {}): StoredChunk {
  return {
    chunk: { id, documentId: `factura/${id.split("#")[0]}`, tenantId: "factura", audience: "public", trust: "trusted", title: "CGV", section: "Article 6", text: "Le client peut résilier à tout moment.", ...overrides },
    contentHash: `hash-${id}`,
    embeddingModel: "test-model",
    embedding: vec(axis),
  };
}

describe.skipIf(!databaseUrl)("Contexte des chunks en base (5.7e)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgKnowledgeChunkRepository;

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
    for (const doc of ["factura/avec", "factura/sans"]) {
      await client.query(
        `INSERT INTO knowledge_documents (id, tenant_id, filename, content_type, content, content_hash, status, uploaded_by, origin)
         VALUES ($1, 'factura', 'test.md', 'text/markdown', '', 'h', 'indexed', 'test', 'repository')`,
        [doc],
      );
    }
    repo = new PgKnowledgeChunkRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("enregistre le contexte et son empreinte, et les rend dans fingerprints", async () => {
    await repo.upsert([stored("avec#0", 0, { context: "Durée de conservation des factures.", contextHash: "ctx-1" })]);

    expect((await repo.fingerprints("factura/avec")).get("avec#0")).toMatchObject({ context: "Durée de conservation des factures.", contextHash: "ctx-1" });
  });

  it("le plein texte voit le CONTEXTE : un mot présent seulement dans le contexte suffit à trouver le chunk", async () => {
    await repo.upsert([
      stored("avec#0", 0, { context: "Combien de temps les factures sont archivées après la résiliation.", contextHash: "ctx-1" }),
      stored("sans#0", 1),
    ]);

    const results = await repo.searchByText("archivage des factures", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["avec#0"]); // « archiv » n'est que dans le contexte
    expect(results[0]?.chunk.context).toBe("Combien de temps les factures sont archivées après la résiliation.");
  });

  it("l'hybride rend aussi le contexte (le reranker le lit) ; un chunk sans contexte n'a pas le champ", async () => {
    await repo.upsert([stored("avec#0", 0, { context: "Résiliation.", contextHash: "c" }), stored("sans#0", 1)]);

    const results = await repo.searchHybrid({ query: "résilier", vector: vec(1), embeddingModel: "test-model", tenantId: "factura", audiences: ["public"], k: 5 });

    expect(results.find((r) => r.chunk.id === "avec#0")?.chunk.context).toBe("Résiliation.");
    expect(results.find((r) => r.chunk.id === "sans#0")?.chunk).not.toHaveProperty("context");
  });
});