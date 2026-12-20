import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import { indexDocumentChunks } from "../../src/knowledge/index-document-chunks.js";
import { InMemoryChunkRepository } from "../helpers/knowledge.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

function chunk(id: string, text: string, overrides: Partial<KnowledgeChunk> = {}): KnowledgeChunk {
  return { id, documentId: "doc", tenantId: "factura", audience: "public", trust: "trusted", title: "Doc", section: "Doc", text, ...overrides };
}

const embedded = (fake: FakeEmbeddingProvider) => fake.calls.flat().length; // nombre de textes envoyés au modèle

describe("indexDocumentChunks", () => {
  it("la première fois, calcule et enregistre le vecteur de chaque chunk", async () => {
    const repo = new InMemoryChunkRepository();
    const fake = new FakeEmbeddingProvider({});

    const report = await indexDocumentChunks("doc", [chunk("a", "un"), chunk("b", "deux")], repo, fake);

    expect(report).toEqual({ added: 2, updated: 0, relabeled: 0, unchanged: 0, deleted: 0 });
    expect(repo.rows.size).toBe(2);
    expect(repo.rows.get("a")?.embeddingModel).toBe("fake");
  });

  it("relancée sans changement, ne recalcule rien (aucun token payé)", async () => {
    const repo = new InMemoryChunkRepository();
    const chunks = [chunk("a", "un"), chunk("b", "deux")];
    await indexDocumentChunks("doc", chunks, repo, new FakeEmbeddingProvider({}));

    const fake = new FakeEmbeddingProvider({});
    const report = await indexDocumentChunks("doc", chunks, repo, fake);

    expect(report).toEqual({ added: 0, updated: 0, relabeled: 0, unchanged: 2, deleted: 0 });
    expect(embedded(fake)).toBe(0);
  });

  it("ne recalcule que le chunk modifié, et retire celui qui a disparu", async () => {
    const repo = new InMemoryChunkRepository();
    await indexDocumentChunks("doc", [chunk("a", "un"), chunk("b", "deux"), chunk("c", "trois")], repo, new FakeEmbeddingProvider({}));

    const fake = new FakeEmbeddingProvider({});
    const report = await indexDocumentChunks("doc", [chunk("a", "un"), chunk("b", "DEUX modifié")], repo, fake);

    expect(report).toEqual({ added: 0, updated: 1, relabeled: 0, unchanged: 1, deleted: 1 });
    expect(embedded(fake)).toBe(1);
    expect([...repo.rows.keys()]).toEqual(["a", "b"]);
  });

  it("recalcule tout si on change de modèle : des vecteurs de deux modèles ne se comparent pas", async () => {
    const repo = new InMemoryChunkRepository();
    const chunks = [chunk("a", "un"), chunk("b", "deux")];
    await indexDocumentChunks("doc", chunks, repo, new FakeEmbeddingProvider({}));

    const otherModel = Object.assign(new FakeEmbeddingProvider({}), { model: "autre-modele" });
    const report = await indexDocumentChunks("doc", chunks, repo, otherModel);

    expect(report.updated).toBe(2);
    expect(repo.rows.get("a")?.embeddingModel).toBe("autre-modele");
  });

  it("met la base à jour si un champ de SÉCURITÉ change, même si le texte n'a pas bougé (3.7c)… SANS repayer l'embedding (5.4b-3)", async () => {
    const repo = new InMemoryChunkRepository();
    await indexDocumentChunks("doc", [chunk("a", "un"), chunk("b", "deux")], repo, new FakeEmbeddingProvider({}));
    const vectorBefore = repo.rows.get("a")?.embedding;

    const fake = new FakeEmbeddingProvider({});
    const report = await indexDocumentChunks(
      "doc", [chunk("a", "un", { trust: "untrusted" }), chunk("b", "deux", { audience: "internal" })], repo, fake,
    );

    expect(report).toEqual({ added: 0, updated: 0, relabeled: 2, unchanged: 0, deleted: 0 });
    expect(embedded(fake)).toBe(0); // 0 token : c'est le but
    expect(repo.rows.get("a")?.chunk.trust).toBe("untrusted");
    expect(repo.rows.get("b")?.chunk.audience).toBe("internal");
    expect(repo.rows.get("a")?.embedding).toBe(vectorBefore); // le même vecteur, gardé tel quel
  });

  it("un chunk indexé AVANT la migration (embeddingHash inconnu) est ré-embeddé une fois, puis plus jamais (5.4b-3)", async () => {
    const repo = new InMemoryChunkRepository();
    await indexDocumentChunks("doc", [chunk("a", "un")], repo, new FakeEmbeddingProvider({}));
    const row = repo.rows.get("a")!;
    repo.rows.set("a", { ...row, embeddingHash: undefined }); // comme une ligne d'avant la colonne embedding_hash

    const first = await indexDocumentChunks("doc", [chunk("a", "un", { trust: "untrusted" })], repo, new FakeEmbeddingProvider({}));
    const second = await indexDocumentChunks("doc", [chunk("a", "un")], repo, new FakeEmbeddingProvider({}));

    expect(first.updated).toBe(1);
    expect(second).toMatchObject({ updated: 0, relabeled: 1 });
  });

  it("ne supprime QUE les chunks disparus de CE document : les autres documents sont intacts (5.1b)", async () => {
    const repo = new InMemoryChunkRepository();
    await indexDocumentChunks("autre", [chunk("x", "texte", { documentId: "autre" })], repo, new FakeEmbeddingProvider({}));
    await indexDocumentChunks("doc", [chunk("a", "un"), chunk("b", "deux")], repo, new FakeEmbeddingProvider({}));

    const report = await indexDocumentChunks("doc", [chunk("a", "un")], repo, new FakeEmbeddingProvider({}));

    expect(report.deleted).toBe(1);
    expect([...repo.rows.keys()].sort()).toEqual(["a", "x"]);
  });

  it("refuse un chunk d'un autre document : un bug d'appel ne doit pas mélanger deux documents", async () => {
    await expect(
      indexDocumentChunks("doc", [chunk("x", "texte", { documentId: "autre" })], new InMemoryChunkRepository(), new FakeEmbeddingProvider({})),
    ).rejects.toThrow(/n'appartient pas/);
  });
});