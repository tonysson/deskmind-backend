import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgKnowledgeChunkRepository, type StoredChunk } from "../../src/repositories/knowledge-chunk-repository.js";
import { PgKnowledgeVersionRepository } from "../../src/repositories/knowledge-version-repository.js";
import type { Trust } from "../../src/types/knowledge.js";

// 5.8a : la version augmente-t-elle par TOUS les chemins ? (PostgreSQL réel, npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("version de la documentation (5.8a)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let chunks: PgKnowledgeChunkRepository;
  let versions: PgKnowledgeVersionRepository;
  let tenant: string; // unique à chaque test : aucun conflit avec tes vraies données ni avec les autres fichiers de tests

  const stored = (n: number, trust: Trust = "trusted", text = `Texte ${n}`): StoredChunk => ({
    chunk: { id: `${tenant}/doc#${n}`, documentId: `${tenant}/doc`, tenantId: tenant, audience: "public", trust, title: "T", section: "S", text },
    contentHash: `h-${text}-${trust}`,
    embeddingModel: "test-model",
    embedding: [1, ...new Array<number>(1535).fill(0)],
  });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    tenant = `test-${randomUUID()}`;
    client = await pool.connect();
    await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
    await client.query(
      `INSERT INTO knowledge_documents (id, tenant_id, filename, content_type, content, content_hash, status, uploaded_by, origin)
       VALUES ($1, $2, 'doc.md', 'text/markdown', '', 'h', 'indexed', 'test', 'repository')`,
      [`${tenant}/doc`, tenant],
    );
    chunks = new PgKnowledgeChunkRepository(client);
    versions = new PgKnowledgeVersionRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  // Fait l'action, et dit si la version a changé.
  async function changes(action: () => Promise<unknown>): Promise<boolean> {
    const before = await versions.current(tenant);
    await action();
    return (await versions.current(tenant)) !== before;
  }

  it("tenant sans aucun changement → version 0", async () => {
    expect(await versions.current(tenant)).toBe("0");
  });

  it("indexer un document fiable, puis modifier son texte → la version change à chaque fois", async () => {
    expect(await changes(() => chunks.upsert([stored(0), stored(1)]))).toBe(true);
    expect(await changes(() => chunks.upsert([stored(0, "trusted", "Le plan Pro coûte 42 €")]))).toBe(true);
  });

  it("un import PAS ENCORE publié ne change rien ; sa publication, oui", async () => {
    expect(await changes(() => chunks.upsert([stored(0, "untrusted")]))).toBe(false);
    expect(await changes(() => chunks.updateLabels([{ chunk: stored(0, "trusted").chunk, contentHash: "h2" }]))).toBe(true);
  });

  it("un document qui n'est PLUS fiable change aussi la version (l'assistant ne peut plus le citer)", async () => {
    await chunks.upsert([stored(0)]);
    expect(await changes(() => chunks.updateLabels([{ chunk: stored(0, "untrusted").chunk, contentHash: "h2" }]))).toBe(true);
  });

  it("supprimer un chunk, ou le DOCUMENT entier (cascade, sans code Node) → la version change", async () => {
    await chunks.upsert([stored(0), stored(1)]);
    expect(await changes(() => chunks.deleteDocumentChunksExcept(`${tenant}/doc`, [`${tenant}/doc#0`]))).toBe(true);
    expect(await changes(() => client.query("DELETE FROM knowledge_documents WHERE id = $1", [`${tenant}/doc`]))).toBe(true);
  });

  it("réindexer sans aucun changement (0 ligne touchée) → même version, le cache reste valable", async () => {
    await chunks.upsert([stored(0)]);
    expect(await changes(() => chunks.deleteDocumentChunksExcept(`${tenant}/doc`, [`${tenant}/doc#0`]))).toBe(false);
  });

  it("changer la documentation d'un tenant ne touche pas la version des autres", async () => {
    const other = await versions.current("un-autre-tenant");
    await chunks.upsert([stored(0)]);
    expect(await versions.current("un-autre-tenant")).toBe(other);
  });
});