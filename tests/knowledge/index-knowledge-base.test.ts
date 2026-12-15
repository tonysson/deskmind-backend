import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import { indexKnowledgeBase } from "../../src/knowledge/index-knowledge-base.js";
import type {
  IndexedFingerprint,
  KnowledgeChunkRepository,
  ScoredChunk,
  StoredChunk,
} from "../../src/repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

// Un faux repository en mémoire : on teste la LOGIQUE d'indexation, sans PostgreSQL.
class InMemoryChunkRepository implements KnowledgeChunkRepository {
  readonly rows = new Map<string, StoredChunk>();

  async fingerprints(): Promise<Map<string, IndexedFingerprint>> {
    return new Map([...this.rows].map(([id, r]) => [id, { contentHash: r.contentHash, embeddingModel: r.embeddingModel }]));
  }
  async upsert(rows: StoredChunk[]): Promise<void> {
    for (const row of rows) this.rows.set(row.chunk.id, row);
  }
  async deleteAllExcept(ids: string[]): Promise<number> {
    const toDelete = [...this.rows.keys()].filter((id) => !ids.includes(id));
    for (const id of toDelete) this.rows.delete(id);
    return toDelete.length;
  }
  async searchByVector(): Promise<ScoredChunk[]> {
    return [];
  }

  async searchByText(): Promise<ScoredChunk[]> {
    return [];
  }
    async searchHybrid(): Promise<ScoredChunk[]> {
    return [];
  }
}

function chunk(id: string, text: string, overrides: Partial<KnowledgeChunk> = {}): KnowledgeChunk {
  return { id, documentId: "doc", tenantId: "factura", audience: "public", trust: "trusted", title: "Doc", section: "Doc", text, ...overrides };
}

const embedded = (fake: FakeEmbeddingProvider) => fake.calls.flat().length; // nombre de textes envoyés au modèle

describe("indexKnowledgeBase", () => {
  it("la première fois, calcule et enregistre le vecteur de chaque chunk", async () => {
    const repo = new InMemoryChunkRepository();
    const fake = new FakeEmbeddingProvider({});

    const report = await indexKnowledgeBase([chunk("a", "un"), chunk("b", "deux")], repo, fake);

    expect(report).toEqual({ added: 2, updated: 0, unchanged: 0, deleted: 0 });
    expect(repo.rows.size).toBe(2);
    expect(repo.rows.get("a")?.embeddingModel).toBe("fake");
  });

  it("relancée sans changement, ne recalcule rien (aucun token payé)", async () => {
    const repo = new InMemoryChunkRepository();
    const chunks = [chunk("a", "un"), chunk("b", "deux")];
    await indexKnowledgeBase(chunks, repo, new FakeEmbeddingProvider({}));

    const fake = new FakeEmbeddingProvider({});
    const report = await indexKnowledgeBase(chunks, repo, fake);

    expect(report).toEqual({ added: 0, updated: 0, unchanged: 2, deleted: 0 });
    expect(embedded(fake)).toBe(0);
  });

  it("ne recalcule que le chunk modifié, et retire celui qui a disparu", async () => {
    const repo = new InMemoryChunkRepository();
    await indexKnowledgeBase([chunk("a", "un"), chunk("b", "deux"), chunk("c", "trois")], repo, new FakeEmbeddingProvider({}));

    const fake = new FakeEmbeddingProvider({});
    const report = await indexKnowledgeBase([chunk("a", "un"), chunk("b", "DEUX modifié")], repo, fake);

    expect(report).toEqual({ added: 0, updated: 1, unchanged: 1, deleted: 1 });
    expect(embedded(fake)).toBe(1);
    expect([...repo.rows.keys()]).toEqual(["a", "b"]);
  });

  it("recalcule tout si on change de modèle : des vecteurs de deux modèles ne se comparent pas", async () => {
    const repo = new InMemoryChunkRepository();
    const chunks = [chunk("a", "un"), chunk("b", "deux")];
    await indexKnowledgeBase(chunks, repo, new FakeEmbeddingProvider({}));

    const otherModel = Object.assign(new FakeEmbeddingProvider({}), { model: "autre-modele" });
    const report = await indexKnowledgeBase(chunks, repo, otherModel);

    expect(report.updated).toBe(2);
    expect(repo.rows.get("a")?.embeddingModel).toBe("autre-modele");
  });

  it("met la base à jour si un champ de SÉCURITÉ change, même si le texte n'a pas bougé (3.7c)", async () => {
    const repo = new InMemoryChunkRepository();
    await indexKnowledgeBase([chunk("a", "un")], repo, new FakeEmbeddingProvider({}));

    const report = await indexKnowledgeBase([chunk("a", "un", { trust: "untrusted" })], repo, new FakeEmbeddingProvider({}));

    expect(report.updated).toBe(1);
    expect(repo.rows.get("a")?.chunk.trust).toBe("untrusted");
  });
});