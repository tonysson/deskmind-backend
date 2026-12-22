import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PgKnowledgeDocumentRepository,
  type DocumentPageQuery,
  type NewDocument,
} from "../../src/repositories/knowledge-document-repository.js";
import type { PageKey } from "../../src/types/page.js";

const databaseUrl = process.env.DATABASE_URL;

function doc(content: string, overrides: Partial<NewDocument> = {}): NewDocument {
  return {
    id: "factura/tarifs", tenantId: "factura", filename: "tarifs.md", contentType: "text/markdown",
    content: Buffer.from(content), contentHash: `hash-${content}`, uploadedBy: "admin-1", origin: "upload", ...overrides,
  };
}

describe.skipIf(!databaseUrl)("PgKnowledgeDocumentRepository (PostgreSQL réel)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgKnowledgeDocumentRepository;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("DELETE FROM knowledge_documents");
    repo = new PgKnowledgeDocumentRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("un nouveau document arrive en 'queued', avec ses octets intacts", async () => {
    expect(await repo.save(doc("v1"))).toEqual({ changed: true, status: "queued" });

    const found = await repo.findById("factura/tarifs");
    expect(found).toMatchObject({ status: "queued", tenantId: "factura", uploadedBy: "admin-1" });
    expect(found?.content.toString()).toBe("v1");
  });

  it("le MÊME fichier réimporté ne change rien : pas de nouvelle indexation à payer", async () => {
    await repo.save(doc("v1"));
    await repo.markProcessing("factura/tarifs", "hash-v1");
    await repo.markIndexed("factura/tarifs", "hash-v1", 3);

    expect(await repo.save(doc("v1"))).toEqual({ changed: false, status: "indexed" });
  });

  it("un fichier MODIFIÉ repart en 'queued'", async () => {
    await repo.save(doc("v1"));
    await repo.markIndexed("factura/tarifs", "hash-v1", 3);

    expect(await repo.save(doc("v2"))).toEqual({ changed: true, status: "queued" });
  });

  it("un document en échec peut être réimporté tel quel (pour réessayer)", async () => {
    await repo.save(doc("v1"));
    await repo.markFailed("factura/tarifs", "hash-v1", "en-tête invalide");

    expect(await repo.save(doc("v1"))).toEqual({ changed: true, status: "queued" });
    expect((await repo.findById("factura/tarifs"))?.error).toBeNull();
  });

  it("refuse un id qui n'appartient pas au tenant (contrainte de la table)", async () => {
    await expect(repo.save(doc("v1", { tenantId: "stocky" }))).rejects.toThrow(/knowledge_documents_id_in_tenant/);
  });

  it("un résultat PÉRIMÉ est ignoré : le fichier a été réimporté pendant l'indexation", async () => {
    await repo.save(doc("v1"));
    await repo.markProcessing("factura/tarifs", "hash-v1");
    await repo.save(doc("v2")); // quelqu'un réimporte pendant qu'on indexe la v1

    expect(await repo.markIndexed("factura/tarifs", "hash-v1", 3)).toBe(false); // le travail sur la v1 n'écrase rien
    expect((await repo.findById("factura/tarifs"))?.status).toBe("queued"); // la v2 attend son tour
  });

  // ── 5.1d-2 : publication (4 yeux) ──
  async function indexedUpload(content = "v1") {
    await repo.save(doc(content));
    await repo.markIndexed("factura/tarifs", `hash-${content}`, 3);
  }

  it("un AUTRE admin publie la version indexée : le document repart en file pour être réindexé fiable", async () => {
    await indexedUpload();

    expect(await repo.publish("factura/tarifs", "factura", "admin-2", "hash-v1")).toBe(true);
    expect(await repo.findById("factura/tarifs")).toMatchObject({ publishedBy: "admin-2", status: "queued" });
  });

  it("celui qui a importé ne peut pas publier, même en appelant le repository directement", async () => {
    await indexedUpload();

    expect(await repo.publish("factura/tarifs", "factura", "admin-1", "hash-v1")).toBe(false);
  });

  it("la BASE refuse aussi l'auto-publication (contrainte four_eyes), même avec un UPDATE à la main", async () => {
    await indexedUpload();

    await expect(
      client.query("UPDATE knowledge_documents SET published_by = uploaded_by, published_at = now()"),
    ).rejects.toThrow(/knowledge_documents_four_eyes/);
  });

  it("on ne publie pas une version qu'on n'a pas relue (fichier réimporté entre-temps)", async () => {
    await indexedUpload("v1");
    await repo.save(doc("v2"));
    await repo.markIndexed("factura/tarifs", "hash-v2", 3);

    expect(await repo.publish("factura/tarifs", "factura", "admin-2", "hash-v1")).toBe(false);
  });

  it("réimporter un document publié efface la publication : le nouveau contenu doit être relu", async () => {
    await indexedUpload("v1");
    await repo.publish("factura/tarifs", "factura", "admin-2", "hash-v1");

    await repo.save(doc("v2"));

    expect(await repo.findById("factura/tarifs")).toMatchObject({ publishedBy: null, publishedAt: null, status: "queued" });
  });

  it("list ne renvoie que le tenant demandé, sans les octets ; delete ne touche pas un autre tenant", async () => {
    await repo.save(doc("v1"));
    await repo.save(doc("s", { id: "stocky/tarifs", tenantId: "stocky" }));

    const { items } = await repo.listPage("factura", { limit: 25, cursor: null, filter: "all", search: null });
    expect(items.map((d) => d.id)).toEqual(["factura/tarifs"]);
    expect(items[0]).not.toHaveProperty("content");
    expect(await repo.delete("stocky/tarifs", "factura")).toBe(false);
    expect(await repo.delete("factura/tarifs", "factura")).toBe(true);
  });

  // 5.2d : la pagination par curseur.
  async function seed(n: number) {
    for (let i = 0; i < n; i++) await repo.save(doc(`d${i}`, { id: `factura/doc-${i}` }));
  }

  async function allPages(limit: number) {
    const ids: string[] = [];
    let key: PageKey | null = null;
    do {
      const cursor: DocumentPageQuery["cursor"] = key ? { key, direction: "after" } : null;
      const page = await repo.listPage("factura", { limit, cursor, filter: "all", search: null });
      ids.push(...page.items.map((d) => d.id));
      key = page.nextKey;
    } while (key);
    return ids;
  }

  it("parcourt toutes les pages sans doublon ni oubli, même quand les dates sont ÉGALES (départage par id)", async () => {
    await seed(5); // dans une transaction, now() est le même pour toutes les lignes : seul l'id départage
    expect(await allPages(2)).toEqual(["factura/doc-4", "factura/doc-3", "factura/doc-2", "factura/doc-1", "factura/doc-0"]);
  });

  it("ne perd aucun document quand deux dates ne diffèrent que de quelques MICROSECONDES", async () => {
    await seed(3);
    // Trois dates dans la MÊME milliseconde : un Date JavaScript les verrait égales.
    await client.query(`UPDATE knowledge_documents SET updated_at = '2026-12-19 10:00:00.000300+00' WHERE id = 'factura/doc-0'`);
    await client.query(`UPDATE knowledge_documents SET updated_at = '2026-12-19 10:00:00.000200+00' WHERE id = 'factura/doc-1'`);
    await client.query(`UPDATE knowledge_documents SET updated_at = '2026-12-19 10:00:00.000100+00' WHERE id = 'factura/doc-2'`);

    expect(await allPages(1)).toEqual(["factura/doc-0", "factura/doc-1", "factura/doc-2"]);
  });

  it("filtre et compte côté SQL", async () => {
    await seed(3);
    await repo.markFailed("factura/doc-0", "hash-d0", "boom");
    await repo.save(doc("git", { id: "factura/git", origin: "repository" }));

    const failed = await repo.listPage("factura", { limit: 25, cursor: null, filter: "failed", search: null });
    expect(failed.items.map((d) => d.id)).toEqual(["factura/doc-0"]);
    expect(await repo.counts("factura")).toEqual({ total: 4, inProgress: 3, failed: 1, pendingReview: 3 });
    expect(await repo.counts("stocky")).toEqual({ total: 0, inProgress: 0, failed: 0, pendingReview: 0 });
  });

  // 5.2e : revenir en arrière, la position, la recherche.
  it("Précédent ramène EXACTEMENT la page d'avant, et la position suit (« 3-4 sur 5 »)", async () => {
    await seed(5);
    const p1 = await repo.listPage("factura", { limit: 2, cursor: null, filter: "all", search: null });
    const p2 = await repo.listPage("factura", { limit: 2, cursor: { key: p1.nextKey!, direction: "after" }, filter: "all", search: null });
    const back = await repo.listPage("factura", { limit: 2, cursor: { key: p2.prevKey!, direction: "before" }, filter: "all", search: null });

    expect(p1).toMatchObject({ total: 5, offset: 0, prevKey: null });
    expect(p2.items.map((d) => d.id)).toEqual(["factura/doc-2", "factura/doc-1"]);
    expect(p2).toMatchObject({ total: 5, offset: 2 });
    expect(back.items.map((d) => d.id)).toEqual(p1.items.map((d) => d.id));
    expect(back.prevKey).toBeNull(); // revenu au début : plus de « Précédent »
    expect(back.nextKey).not.toBeNull();
  });

  it("cherche dans le nom et l'id, sans que % ou _ tapés par l'admin deviennent des jokers", async () => {
    await seed(3);
    await repo.save(doc("x", { id: "factura/remise_100%", filename: "remise_100%.md" }));

    const found = await repo.listPage("factura", { limit: 25, cursor: null, filter: "all", search: "DOC-1" });
    expect(found.items.map((d) => d.id)).toEqual(["factura/doc-1"]); // ILIKE : insensible à la casse
    expect(found.total).toBe(1);
    const percent = await repo.listPage("factura", { limit: 25, cursor: null, filter: "all", search: "_100%" });
    expect(percent.items.map((d) => d.id)).toEqual(["factura/remise_100%"]);
    expect((await repo.listPage("factura", { limit: 25, cursor: null, filter: "all", search: "%" })).total).toBe(1);
  });

  describe("5.3c : PDF", () => {
    const metadata = {
      id: "factura/pdf/grille", tenant: "factura", title: "Grille", product: "core", version: "2026",
      audience: "public" as const, source: "official" as const, lang: "fr", updated_at: "2026-09-15",
    };
    const pdf = (overrides: Partial<NewDocument> = {}) =>
      doc("%PDF", { id: "factura/pdf/grille", filename: "grille.pdf", contentType: "application/pdf", metadata, ...overrides });

    it("enregistre un PDF avec ses métadonnées (jsonb relu en objet)", async () => {
      await repo.save(pdf());
      expect(await repo.findById("factura/pdf/grille")).toMatchObject({ contentType: "application/pdf", metadata });
    });

    // Deux tests : après une erreur SQL, la transaction du test est annulée, on ne peut plus rien y faire.
    it("la base refuse un PDF sans métadonnées", async () => {
      await expect(repo.save(pdf({ metadata: null }))).rejects.toThrow(/knowledge_documents_metadata_consistent/);
    });

    it("la base refuse un Markdown qui aurait des métadonnées à part (deux sources de vérité)", async () => {
      await expect(repo.save(doc("md", { metadata }))).rejects.toThrow(/knowledge_documents_metadata_consistent/);
    });
  });

  it("markIndexed enregistre le rapport du passage et CUMULE tokens et coût (5.4b-2)", async () => {
    await repo.save(doc("v1"));
    const run = { added: 3, updated: 0, unchanged: 0, deleted: 0, tokens: 400, costUsd: 0.000008, durationMs: 900, embeddingModel: "m" };

    await repo.markIndexed("factura/tarifs", "hash-v1", 3, run);
    await repo.markIndexed("factura/tarifs", "hash-v1", 3, { ...run, added: 0, updated: 3, tokens: 400 });

    const found = await repo.findById("factura/tarifs");
    expect(found?.indexReport).toMatchObject({ added: 0, updated: 3, tokens: 400 });
    expect(found?.embeddingTokensTotal).toBe(800);
    expect(found?.embeddingCostUsdTotal).toBeCloseTo(0.000016, 8);
  });

  it("markRejected : statut 'rejected', raisons en jsonb, visible dans « En échec » ; un nouveau fichier efface le refus (5.5c)", async () => {
    await repo.save(doc("v1"));
    const rejection = {
      stage: "personal_data" as const,
      reason: "Données personnelles repérées : e-mail (1).",
      findings: [{ kind: "email" as const, count: 1, examples: ["c•••@gmail.com"] }],
    };

    expect(await repo.markRejected("factura/tarifs", "hash-v1", rejection)).toBe(true);

    expect(await repo.findById("factura/tarifs")).toMatchObject({ status: "rejected", rejection, error: rejection.reason, chunkCount: 0 });
    const failed = await repo.listPage("factura", { limit: 25, cursor: null, filter: "failed", search: null });
    expect(failed.items[0]).toMatchObject({ id: "factura/tarifs", rejection }); // la liste porte aussi le détail
    expect((await repo.counts("factura")).failed).toBe(1);
    // Le MÊME fichier ne repart pas (il serait refusé pareil) ; un fichier CORRIGÉ, si.
    expect(await repo.save(doc("v1"))).toEqual({ changed: false, status: "rejected" });
    expect(await repo.save(doc("v2"))).toEqual({ changed: true, status: "queued" });
    expect(await repo.findById("factura/tarifs")).toMatchObject({ rejection: null, error: null });
  });

  it("saveReview : la relecture est gardée avec CETTE version, et effacée par un nouveau fichier (5.5d)", async () => {
    await repo.save(doc("v1"));
    const review = {
      status: "done" as const, flags: [{ chunkId: "factura/tarifs#3", reason: "Cite un client nommé." }],
      windows: 1, model: "claude-haiku-5-5", inputTokens: 4000, outputTokens: 40, costUsd: 0.00042,
    };

    expect(await repo.saveReview("factura/tarifs", "hash-autre", review)).toBe(false); // une autre version : ignoré
    expect(await repo.saveReview("factura/tarifs", "hash-v1", review)).toBe(true);
    const page = await repo.listPage("factura", { limit: 25, cursor: null, filter: "all", search: null });
    expect(page.items[0]?.review).toEqual(review); // la liste le porte aussi (« 1 à vérifier »)

    await repo.save(doc("v2"));
    expect((await repo.findById("factura/tarifs"))?.review).toBeNull();
  });
});