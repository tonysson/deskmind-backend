import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgKnowledgeChunkRepository, type ScoredChunk, type StoredChunk } from "../../src/repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

// Test d'INTÉGRATION : il parle à un vrai PostgreSQL (docker compose up -d, puis npm run test:db).
// Sans DATABASE_URL, il est ignoré : `npx vitest run` reste rapide et marche sans Docker.
const databaseUrl = process.env.DATABASE_URL;

// Un vecteur de 1 536 dimensions qui pointe surtout dans la direction `axis` (la colonne impose cette taille).
function vec(axis: number, noise = 0): number[] {
  const v = new Array<number>(1536).fill(0);
  v[axis] = 1;
  v[axis + 1] = noise;
  return v;
}

function stored(id: string, embedding: number[], overrides: Partial<KnowledgeChunk> = {}, model = "test-model"): StoredChunk {
  const tenantId = overrides.tenantId ?? "factura";
  return {
    // 5.1b : un document s'appelle "tenant/nom" (contrainte de la table knowledge_documents)
    chunk: { id, documentId: `${tenantId}/${id.split("#")[0] ?? id}`, tenantId, audience: "public", trust: "trusted", title: "T", section: "S", text: id, ...overrides },
    contentHash: `hash-${id}`,
    embeddingModel: model,
    embedding,
  };
}

// 5.1b : un chunk doit appartenir à un document existant (clé étrangère). Ces tests parlent de RECHERCHE :
// ce repository de test crée d'abord, sans bruit, le document parent de chaque chunk.
class TestChunkRepository extends PgKnowledgeChunkRepository {
  constructor(private readonly client: pg.PoolClient) {
    super(client);
  }
  override async upsert(rows: StoredChunk[]): Promise<void> {
    for (const { chunk } of rows) {
      await this.client.query(
        `INSERT INTO knowledge_documents (id, tenant_id, filename, content_type, content, content_hash, status, uploaded_by, origin)
         VALUES ($1, $2, 'test.md', 'text/markdown', '', 'h', 'indexed', 'test', 'repository') ON CONFLICT (id) DO NOTHING`,
        [chunk.documentId, chunk.tenantId],
      );
    }
    await super.upsert(rows);
  }
}

describe.skipIf(!databaseUrl)("PgKnowledgeChunkRepository (PostgreSQL réel)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgKnowledgeChunkRepository;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });

  // Chaque test tourne dans une transaction annulée à la fin : la base (et ton index réel) reste intacte.
  beforeEach(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("DELETE FROM knowledge_documents"); // et leurs chunks (cascade)… dans la transaction seulement
    repo = new TestChunkRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("enregistre des chunks puis les retrouve du plus proche au plus lointain", async () => {
    await repo.upsert([stored("a#0", vec(0)), stored("b#0", vec(10)), stored("c#0", vec(0, 0.5))]);

    const results = await repo.searchByVector(vec(0), "test-model", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["a#0", "c#0", "b#0"]);
    expect(results[0]?.score).toBeCloseTo(1); // même direction
    expect(results[2]?.score).toBeCloseTo(0); // perpendiculaire
    expect(results[0]?.chunk).toMatchObject({ documentId: "factura/a", tenantId: "factura", audience: "public" });
  });

  it("ne renvoie jamais un chunk d'un autre tenant, ni un chunk interne au public", async () => {
    await repo.upsert([
      stored("stocky#0", vec(0), { tenantId: "stocky" }),
      stored("interne#0", vec(0), { audience: "internal" }),
      stored("public#0", vec(10)),
    ]);

    const results = await repo.searchByVector(vec(0), "test-model", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["public#0"]);
  });

  it("ignore les vecteurs produits par un autre modèle", async () => {
    await repo.upsert([stored("ancien#0", vec(0), {}, "ancien-modele"), stored("actuel#0", vec(10))]);

    const results = await repo.searchByVector(vec(0), "test-model", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["actuel#0"]);
  });

  it("met à jour un chunk existant au lieu de le dupliquer, et supprime ceux qui ont disparu DU DOCUMENT", async () => {
    await repo.upsert([stored("a#0", vec(0)), stored("a#1", vec(1))]);
    await repo.upsert([{ ...stored("a#0", vec(0)), contentHash: "nouveau" }]);

    expect((await repo.fingerprints("factura/a")).get("a#0")?.contentHash).toBe("nouveau");
    expect(await repo.deleteDocumentChunksExcept("factura/a", ["a#0"])).toBe(1);
    expect([...(await repo.fingerprints("factura/a")).keys()]).toEqual(["a#0"]);
  });

  it("indexer un document ne touche JAMAIS les chunks des autres documents (5.1b)", async () => {
    await repo.upsert([stored("a#0", vec(0)), stored("b#0", vec(1)), stored("b#1", vec(2))]);

    expect(await repo.deleteDocumentChunksExcept("factura/a", [])).toBe(1); // a#0 seulement

    expect([...(await repo.fingerprints("factura/b")).keys()].sort()).toEqual(["b#0", "b#1"]);
  });

  it("supprimer un document supprime ses chunks : pas de chunk orphelin dans les réponses (5.1b)", async () => {
    await repo.upsert([stored("a#0", vec(0)), stored("b#0", vec(10))]);

    await client.query("DELETE FROM knowledge_documents WHERE id = 'factura/a'");

    const results = await repo.searchByVector(vec(0), "test-model", "factura", ["public"], 5);
    expect(results.map((r) => r.chunk.id)).toEqual(["b#0"]);
  });

  it("refuse un vecteur qui n'a pas 1 536 dimensions", async () => {
    await expect(repo.upsert([stored("court#0", [1, 0, 0])])).rejects.toThrow(/1536/);
  });
  it("recherche par mots : retrouve « prélèvement » pour « prélevé », avec ou sans accents", async () => {
    await repo.upsert([
      stored("cgv#4", vec(0), { text: "Erreur de facturation (double prélèvement) : remboursement sous 10 jours." }),
      stored("relances#1", vec(1), { text: "Les relances partent à 9 h." }),
    ]);

    for (const question of ["J'ai été prélevé deux fois", "j ai ete preleve deux fois"]) {
      const results = await repo.searchByText(question, "factura", ["public"], 5);
      expect(results.map((r) => r.chunk.id)).toEqual(["cgv#4"]);
    }
  });

  it("recherche par mots : OU entre les mots, et le chunk qui en contient le plus passe devant", async () => {
    await repo.upsert([
      stored("un-mot#0", vec(0), { text: "Le remboursement est possible." }),
      stored("deux-mots#0", vec(1), { text: "Après un double prélèvement, remboursement sous 10 jours." }),
    ]);

    const results = await repo.searchByText("prélevé deux fois, quand suis-je remboursé ?", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["deux-mots#0", "un-mot#0"]);
  });

  it("recherche par mots : même filtre de sécurité que la recherche vectorielle", async () => {
    await repo.upsert([
      stored("stocky#0", vec(0), { tenantId: "stocky", text: "remboursement" }),
      stored("interne#0", vec(0), { audience: "internal", text: "remboursement" }),
      stored("public#0", vec(0), { text: "remboursement" }),
    ]);

    const results = await repo.searchByText("remboursé", "factura", ["public"], 5);

    expect(results.map((r) => r.chunk.id)).toEqual(["public#0"]);
  });
  it("hybride : un chunk trouvé par les DEUX recherches passe devant ceux trouvés par une seule", async () => {
    await repo.upsert([
      stored("sens-seul#0", vec(0), { text: "Les relances partent à 9 h." }),               // proche en sens, aucun mot commun
      stored("mots-seuls#0", vec(10), { text: "Le remboursement est possible." }),         // mot commun, sens éloigné
      stored("les-deux#0", vec(0, 0.3), { text: "Double prélèvement : remboursement." }),  // proche en sens ET mots communs
    ]);

    const results = await repo.searchHybrid({
      query: "J'ai été prélevé deux fois, quand suis-je remboursé ?",
      vector: vec(0),
      embeddingModel: "test-model",
      tenantId: "factura",
      audiences: ["public"],
      k: 5,
    });

    expect(results[0]?.chunk.id).toBe("les-deux#0");
    expect(results.map((r) => r.chunk.id).sort()).toEqual(["les-deux#0", "mots-seuls#0", "sens-seul#0"]);
    // RRF avec k = 60 : 1er dans les deux listes → 1/61 + 1/61
    expect(results[0]?.score).toBeCloseTo(2 / 61);
  });

  it("hybride : même filtre de sécurité, pour les deux recherches", async () => {
    await repo.upsert([
      stored("stocky#0", vec(0), { tenantId: "stocky", text: "remboursement" }),
      stored("interne#0", vec(0), { audience: "internal", text: "remboursement" }),
      stored("public#0", vec(10), { text: "relances" }),
    ]);

    const results = await repo.searchHybrid({
      query: "remboursé", vector: vec(0), embeddingModel: "test-model",
      tenantId: "factura", audiences: ["public"], k: 5,
    });

    expect(results.map((r) => r.chunk.id)).toEqual(["public#0"]);
  });

  it("ne renvoie jamais un chunk non fiable, quelle que soit la recherche (3.7c)", async () => {
    await repo.upsert([
      stored("forum#0", vec(0), { trust: "untrusted", text: "remboursement sur simple demande" }),
      stored("cgv#0", vec(10), { text: "remboursement sous 10 jours" }),
    ]);
    const ids = (results: ScoredChunk[]) => results.map((r) => r.chunk.id);

    expect(ids(await repo.searchByVector(vec(0), "test-model", "factura", ["public", "internal"], 5))).toEqual(["cgv#0"]);
    expect(ids(await repo.searchByText("remboursement", "factura", ["public", "internal"], 5))).toEqual(["cgv#0"]);
    expect(ids(await repo.searchHybrid({
      query: "remboursement", vector: vec(0), embeddingModel: "test-model",
      tenantId: "factura", audiences: ["public", "internal"], k: 5,
    }))).toEqual(["cgv#0"]);
  });

  it("findById : même filtre de sécurité que les recherches (tenant, audience, confiance) (4.4b)", async () => {
    await repo.upsert([
      stored("pub#0", vec(0)),
      stored("int#0", vec(1), { audience: "internal" }),
      stored("forum#0", vec(2), { trust: "untrusted" }),
      stored("stocky#0", vec(3), { tenantId: "stocky" }),
    ]);

    expect(await repo.findById("pub#0", "factura", ["public"])).toMatchObject({ id: "pub#0", title: "T", text: "pub#0" });
    expect(await repo.findById("int#0", "factura", ["public"])).toBeNull(); // interne, demandé en public
    expect(await repo.findById("int#0", "factura", ["public", "internal"])).toMatchObject({ id: "int#0" });
    expect(await repo.findById("forum#0", "factura", ["public"])).toBeNull(); // non fiable : jamais
    expect(await repo.findById("stocky#0", "factura", ["public"])).toBeNull(); // autre tenant
    expect(await repo.findById("absent#0", "factura", ["public"])).toBeNull();
  });

  it("listByDocument : dans l'ordre NUMÉRIQUE (#2 avant #10), non fiables compris, jamais pour un autre tenant (5.4a)", async () => {
    const ids = [10, 2, 0, 11, 1].map((n) => `g#${n}`);
    await repo.upsert(ids.map((id, i) => stored(id, vec(i), { trust: id === "g#2" ? "untrusted" : "trusted" })));

    const first = await repo.listByDocument("factura/g", "factura", -1, 3);
    const rest = await repo.listByDocument("factura/g", "factura", 2, 3);

    expect(first.total).toBe(5);
    expect(first.chunks.map((c) => c.position)).toEqual([0, 1, 2, 10]); // limit + 1 : « il y a une suite »
    expect(first.chunks[2]?.chunk.trust).toBe("untrusted");
    expect(rest.chunks.map((c) => c.chunk.id)).toEqual(["g#10", "g#11"]);
    expect((await repo.listByDocument("factura/g", "stocky", -1, 3)).total).toBe(0); // le bon id, le mauvais tenant : rien
  });

  it("updateLabels change audience et trust, garde le vecteur et son empreinte (5.4b-3)", async () => {
    await repo.upsert([{ ...stored("e#0", vec(4)), embeddingHash: "vh-1" }]);

    await repo.updateLabels([{ chunk: { ...stored("e#0", vec(4)).chunk, audience: "internal", trust: "untrusted" }, contentHash: "row-2" }]);

    expect((await repo.fingerprints("factura/e")).get("e#0")).toEqual({ contentHash: "row-2", embeddingModel: "test-model", embeddingHash: "vh-1", context: null, contextHash: null });
    const { rows } = await client.query("SELECT audience, trust, embedding <=> $1 AS distance FROM knowledge_chunks WHERE id = 'e#0'", [`[${vec(4).join(",")}]`]);
    expect(rows[0]).toMatchObject({ audience: "internal", trust: "untrusted" });
    expect(Number(rows[0].distance)).toBeCloseTo(0); // le même vecteur
  });
});
