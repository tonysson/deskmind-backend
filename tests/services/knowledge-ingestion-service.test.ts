import { readFile } from "node:fs/promises";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { EmbeddingError } from "../../src/embeddings/embedding-error.js";
import { FakeEmbeddingProvider } from "../../src/embeddings/fake-embedding-provider.js";
import type { DocumentGuard } from "../../src/knowledge/import-guard.js";
import { LlmError } from "../../src/llm/llm-error.js";
import type { DocumentRejection, DocumentReview } from "../../src/repositories/knowledge-document-repository.js";
import { KnowledgeIngestionService } from "../../src/services/knowledge-ingestion-service.js";
import type { DocumentMetadata, KnowledgeChunk } from "../../src/types/knowledge.js";
import { InMemoryChunkRepository, InMemoryDocumentRepository } from "../helpers/knowledge.js";

const MARKDOWN = `---
id: factura/tarifs
tenant: factura
title: Tarifs
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-09-15
---

# Tarifs

## Starter
15 € par mois.

## Pro
39 € par mois.
`;

// 5.5c : un faux garde-fou. Il note ce qu'on lui montre, et répond ce qu'on lui dit de répondre.
class StubGuard implements DocumentGuard {
  readonly checked: string[] = [];
  readonly reviewed: string[][] = []; // 5.5d : les ids des chunks relus, à chaque relecture
  constructor(
    private readonly answer: () => Promise<DocumentRejection | null> = async () => null,
    private readonly reviewAnswer: (chunks: KnowledgeChunk[]) => Promise<DocumentReview> = async () => NO_FLAGS,
  ) {}
  async check(filename: string): Promise<DocumentRejection | null> {
    this.checked.push(filename);
    return this.answer();
  }
  async review(_filename: string, chunks: KnowledgeChunk[]): Promise<DocumentReview> {
    this.reviewed.push(chunks.map((c) => c.id));
    return this.reviewAnswer(chunks);
  }
}

const NO_FLAGS: DocumentReview = { status: "done", flags: [], windows: 1, model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 20, costUsd: 0.0001 };

const CV_REJECTION: DocumentRejection = {
  stage: "classification", reason: "Le document porte sur une personne identifiable (CV).", kind: "CV",
  modelReason: "Parcours professionnel d'une personne.", supportDocument: false, aboutPerson: true,
  suspiciousInstructions: false, model: "claude-haiku-5-5",
};

function setup(markdown = MARKDOWN, guard: DocumentGuard | null = new StubGuard()) {
  const documents = new InMemoryDocumentRepository();
  const chunks = new InMemoryChunkRepository();
  const embeddings = new FakeEmbeddingProvider({});
  const service = new KnowledgeIngestionService(documents, chunks, () => embeddings, pino({ level: "silent" }), guard);
  const save = (content: string, contentHash = "h1", origin: "repository" | "upload" = "repository") =>
    documents.save({
      id: "factura/tarifs", tenantId: "factura", filename: "tarifs.md", contentType: "text/markdown",
      content: Buffer.from(content), contentHash, uploadedBy: "admin-1", origin,
    });
  return { documents, chunks, embeddings, service, save: () => save(markdown), saveUpload: () => save(markdown, "h1", "upload") };
}

describe("KnowledgeIngestionService.indexDocument", () => {
  it("découpe le document, enregistre ses chunks, et le passe en 'indexed'", async () => {
    const { service, save, documents, chunks } = setup();
    await save();

    const outcome = await service.indexDocument("factura/tarifs");

    expect(outcome).toMatchObject({ status: "indexed", chunkCount: 2 });
    expect(await documents.findById("factura/tarifs")).toMatchObject({ status: "indexed", chunkCount: 2, error: null });
    expect(chunks.rows.size).toBe(2);
  });

  it("idempotent : relancé (une tâche peut tourner deux fois), il ne paie aucun embedding de plus", async () => {
    const { service, save, embeddings } = setup();
    await save();
    await service.indexDocument("factura/tarifs");
    const sent = embeddings.calls.flat().length;

    await service.indexDocument("factura/tarifs");

    expect(embeddings.calls.flat().length).toBe(sent);
  });

  it("enregistre le rapport du passage avec le document, et cumule les tokens (5.4b-2)", async () => {
    const { service, save, documents } = setup();
    await save();

    await service.indexDocument("factura/tarifs");
    const first = await documents.findById("factura/tarifs");
    await service.indexDocument("factura/tarifs"); // rien n'a changé
    const second = await documents.findById("factura/tarifs");

    expect(first?.indexReport).toMatchObject({ added: 2, updated: 0, unchanged: 0, deleted: 0 });
    expect(first?.indexReport?.tokens).toBeGreaterThan(0);
    expect(first?.embeddingTokensTotal).toBe(first?.indexReport?.tokens);
    expect(second?.indexReport).toMatchObject({ added: 0, updated: 0, unchanged: 2, tokens: 0 });
    expect(second?.embeddingTokensTotal).toBe(first?.embeddingTokensTotal); // le 2e passage n'a rien coûté
  });

  it("compte les tokens de CE document : quelque chose la 1re fois, 0 quand rien n'a changé (5.1d-1)", async () => {
    const { service, save } = setup();
    await save();

    const first = await service.indexDocument("factura/tarifs");
    const second = await service.indexDocument("factura/tarifs");

    expect(first.status === "indexed" && first.tokens).toBeGreaterThan(0);
    expect(second).toMatchObject({ status: "indexed", tokens: 0 });
  });

  it("accepte un fichier qui commence par un BOM (éditeur Windows)", async () => {
    const { service, save } = setup("\uFEFF" + MARKDOWN);
    await save();

    expect((await service.indexDocument("factura/tarifs")).status).toBe("indexed");
  });

  it("en-tête invalide → 'failed' avec un message lisible, SANS relancer d'erreur (réessayer ne servirait à rien)", async () => {
    const { service, save, documents } = setup(MARKDOWN.replace("audience: public", "audience: tout-le-monde"));
    await save();

    const outcome = await service.indexDocument("factura/tarifs");

    expect(outcome.status).toBe("failed");
    expect((await documents.findById("factura/tarifs"))?.error).toMatch(/audience/);
  });

  it("refuse un en-tête qui change l'identité du document", async () => {
    const { service, save } = setup(MARKDOWN.replace("id: factura/tarifs", "id: factura/autre"));
    await save();

    expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "failed", error: expect.stringMatching(/id de l'en-tête/) });
  });

  it("panne passagère (embeddings) : relance l'erreur, et ne marque 'failed' qu'à la dernière tentative", async () => {
    const { service, save, documents, embeddings } = setup();
    embeddings.embedPassages = async () => {
      throw new Error("OpenAI 503");
    };
    await save();

    await expect(service.indexDocument("factura/tarifs", { isLastAttempt: false })).rejects.toThrow("OpenAI 503");
    expect((await documents.findById("factura/tarifs"))?.status).toBe("processing"); // la file va réessayer

    await expect(service.indexDocument("factura/tarifs", { isLastAttempt: true })).rejects.toThrow("OpenAI 503");
    expect((await documents.findById("factura/tarifs"))?.status).toBe("failed");
  });

  it("document supprimé entre-temps → 'skipped', sans erreur", async () => {
    const { service } = setup();

    expect(await service.indexDocument("factura/inconnu")).toEqual({ status: "skipped", reason: "missing" });
  });

  it("clé refusée (erreur définitive du fournisseur) : 'failed' TOUT DE SUITE, sans relancer d'erreur (5.1d-1)", async () => {
    const { service, save, documents, embeddings } = setup();
    embeddings.embedPassages = async () => {
      throw new EmbeddingError("auth", "401 Incorrect API key provided: sk-faux");
    };
    await save();

    const outcome = await service.indexDocument("factura/tarifs", { isLastAttempt: false }); // même pas la dernière tentative

    expect(outcome).toMatchObject({ status: "failed", error: expect.stringMatching(/configuration du serveur/) });
    const doc = await documents.findById("factura/tarifs");
    expect(doc?.status).toBe("failed");
    expect(doc?.error).not.toMatch(/sk-faux/); // jamais le message brut du fournisseur
  });

  it("trop de requêtes (429) : erreur passagère, relancée pour que la file réessaie (5.1d-1)", async () => {
    const { service, save, embeddings } = setup();
    embeddings.embedPassages = async () => {
      throw new EmbeddingError("rate_limited", "429 Rate limit reached");
    };
    await save();

    await expect(service.indexDocument("factura/tarifs", { isLastAttempt: false })).rejects.toThrow(/Rate limit/);
  });

  it("un document importé par le web et pas encore publié est indexé NON fiable (5.1d-2)", async () => {
    const { service, saveUpload, chunks } = setup();
    await saveUpload();

    await service.indexDocument("factura/tarifs");

    expect([...chunks.rows.values()].every((r) => r.chunk.trust === "untrusted")).toBe(true);
  });

  it("une fois publié par un autre admin, il est réindexé fiable (5.1d-2)", async () => {
    const { service, saveUpload, documents, chunks } = setup();
    await saveUpload();
    await service.indexDocument("factura/tarifs");
    await documents.publish("factura/tarifs", "factura", "admin-2", "h1");

    const outcome = await service.indexDocument("factura/tarifs");

    expect([...chunks.rows.values()].every((r) => r.chunk.trust === "trusted")).toBe(true);
    // 5.4b-3 : le texte n'a pas changé, seule l'étiquette : on ne repaie PAS les embeddings.
    expect(outcome).toMatchObject({ status: "indexed", tokens: 0, report: { relabeled: 2, updated: 0 } });
  });

  describe("5.5c : garde-fou d'import", () => {
    it("un import web refusé → 'rejected' avec ses raisons, AUCUN embedding payé, aucun chunk", async () => {
      const guard = new StubGuard(async () => CV_REJECTION);
      const { service, saveUpload, documents, chunks, embeddings } = setup(MARKDOWN, guard);
      await saveUpload();

      const outcome = await service.indexDocument("factura/tarifs");

      expect(outcome).toEqual({ status: "rejected", rejection: CV_REJECTION });
      expect(await documents.findById("factura/tarifs")).toMatchObject({
        status: "rejected", rejection: CV_REJECTION, error: CV_REJECTION.reason, chunkCount: 0,
      });
      expect(embeddings.calls).toEqual([]); // rien n'est parti chez OpenAI
      expect(chunks.rows.size).toBe(0);
    });

    it("refusé en remplaçant une version déjà indexée → les anciens chunks partent aussi", async () => {
      let answer: DocumentRejection | null = null;
      const { service, saveUpload, documents, chunks } = setup(MARKDOWN, new StubGuard(async () => answer));
      await saveUpload();
      await service.indexDocument("factura/tarifs");
      expect(chunks.rows.size).toBe(2);

      answer = CV_REJECTION; // la nouvelle version est refusée
      await documents.save({
        id: "factura/tarifs", tenantId: "factura", filename: "tarifs.md", contentType: "text/markdown",
        content: Buffer.from(MARKDOWN + "\nAjout.\n"), contentHash: "h2", uploadedBy: "admin-1", origin: "upload",
      });
      await service.indexDocument("factura/tarifs");

      expect(chunks.rows.size).toBe(0);
    });

    it("accepté → indexé normalement (le garde-fou a bien vu le document)", async () => {
      const guard = new StubGuard();
      const { service, saveUpload } = setup(MARKDOWN, guard);
      await saveUpload();

      expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "indexed" });
      expect(guard.checked).toEqual(["tarifs.md"]);
    });

    it("un document du dépôt (kb:import) ne passe PAS par le garde-fou", async () => {
      const guard = new StubGuard(async () => CV_REJECTION);
      const { service, save } = setup(MARKDOWN, guard);
      await save();

      expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "indexed" });
      expect(guard.checked).toEqual([]);
    });

    it("à la publication, pas de second contrôle : même contenu, déjà contrôlé", async () => {
      const guard = new StubGuard();
      const { service, saveUpload, documents } = setup(MARKDOWN, guard);
      await saveUpload();
      await service.indexDocument("factura/tarifs");
      await documents.publish("factura/tarifs", "factura", "admin-2", "h1");

      await service.indexDocument("factura/tarifs");

      expect(guard.checked).toHaveLength(1); // le contrôle de l'import, pas un de plus
    });

    it("pas de garde-fou configuré + import web → 'failed', jamais indexé sans contrôle (fail closed)", async () => {
      const { service, saveUpload, chunks } = setup(MARKDOWN, null);
      await saveUpload();

      expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "failed", error: expect.stringMatching(/contrôle automatique/) });
      expect(chunks.rows.size).toBe(0);
    });

    it("LLM en erreur définitive (réponse inutilisable) → 'failed' tout de suite, sans réessayer", async () => {
      const guard = new StubGuard(async () => {
        throw new LlmError("invalid_output", "Classification coupée");
      });
      const { service, saveUpload, chunks } = setup(MARKDOWN, guard);
      await saveUpload();

      const outcome = await service.indexDocument("factura/tarifs", { isLastAttempt: false });

      expect(outcome).toMatchObject({ status: "failed" });
      expect(chunks.rows.size).toBe(0);
    });

    it("LLM surchargé (passager) → l'erreur est relancée : la file réessaiera", async () => {
      const guard = new StubGuard(async () => {
        throw new LlmError("overloaded", "529");
      });
      const { service, saveUpload, documents } = setup(MARKDOWN, guard);
      await saveUpload();

      await expect(service.indexDocument("factura/tarifs", { isLastAttempt: false })).rejects.toThrow("529");
      expect((await documents.findById("factura/tarifs"))?.status).toBe("processing");
    });
  });

  describe("5.5d : lecture complète en mode signalement", () => {
    it("un import web accepté est relu en ENTIER (tous ses chunks) ; les signalements sont enregistrés, le document est indexé", async () => {
      const guard = new StubGuard(undefined, async (chunks) => ({
        ...NO_FLAGS, flags: [{ chunkId: chunks[1]!.id, reason: "Cite un client nommé et son litige." }],
      }));
      const { service, saveUpload, documents } = setup(MARKDOWN, guard);
      await saveUpload();

      expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "indexed" }); // signaler ne bloque pas
      expect(guard.reviewed).toEqual([["factura/tarifs#0", "factura/tarifs#1"]]);
      expect((await documents.findById("factura/tarifs"))?.review?.flags).toEqual([
        { chunkId: "factura/tarifs#1", reason: "Cite un client nommé et son litige." },
      ]);
    });

    it("relecture impossible → indexé quand même, mais l'échec est ENREGISTRÉ (l'écran le dira)", async () => {
      const guard = new StubGuard(undefined, async () => {
        throw new LlmError("overloaded", "529");
      });
      const { service, saveUpload, documents } = setup(MARKDOWN, guard);
      await saveUpload();

      expect(await service.indexDocument("factura/tarifs")).toMatchObject({ status: "indexed" });
      expect((await documents.findById("factura/tarifs"))?.review).toMatchObject({ status: "failed", flags: [] });
    });

    it("pas de 2e relecture : ni au réessai de la file, ni à la publication, ni pour un document du dépôt", async () => {
      const guard = new StubGuard();
      const { service, saveUpload, save, documents } = setup(MARKDOWN, guard);
      await saveUpload();
      await service.indexDocument("factura/tarifs");
      await service.indexDocument("factura/tarifs"); // la file relance la même tâche
      await documents.publish("factura/tarifs", "factura", "admin-2", "h1");
      await service.indexDocument("factura/tarifs");
      expect(guard.reviewed).toHaveLength(1);

      await documents.delete("factura/tarifs", "factura");
      await save(); // un document du dépôt Git
      await service.indexDocument("factura/tarifs");
      expect(guard.reviewed).toHaveLength(1);
    });
  });

  describe("5.3c : PDF", () => {
    const metadata: DocumentMetadata = {
      id: "factura/pdf/grille-tarifaire-2026", tenant: "factura", title: "Grille tarifaire Factura 2026", product: "core",
      version: "2026", audience: "public", source: "official", lang: "fr", updated_at: "2026-09-15",
    };
    async function savePdf(
      documents: InMemoryDocumentRepository,
      overrides: { content?: Buffer; metadata?: DocumentMetadata | null; origin?: "repository" | "upload" } = {},
    ) {
      const content = overrides.content ?? (await readFile("data/kb/factura/pdf/grille-tarifaire-2026.pdf"));
      await documents.save({
        id: metadata.id, tenantId: "factura", filename: "grille-tarifaire-2026.pdf", contentType: "application/pdf",
        content, contentHash: "p1", uploadedBy: "kb:import", origin: overrides.origin ?? "repository",
        metadata: overrides.metadata === undefined ? metadata : overrides.metadata,
      });
    }

    it("un PDF devient des chunks, avec les sections retrouvées par extract-pdf", async () => {
      const { service, documents, chunks } = setup();
      await savePdf(documents);

      const outcome = await service.indexDocument(metadata.id);

      expect(outcome).toMatchObject({ status: "indexed", chunkCount: 4 });
      const sections = [...chunks.rows.values()].map((r) => r.chunk.section);
      expect(sections).toContain("Grille tarifaire Factura 2026 > 1. Abonnements");
      // Les métadonnées viennent de la colonne, pas du PDF.
      expect([...chunks.rows.values()][0]?.chunk).toMatchObject({ title: "Grille tarifaire Factura 2026", audience: "public" });
    });

    it("un PDF sans texte (scan) → 'failed' avec un message clair, sans réessayer", async () => {
      const { service, documents } = setup();
      const blank = Buffer.from(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
          "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
      );
      await savePdf(documents, { content: blank });

      const outcome = await service.indexDocument(metadata.id);

      expect(outcome).toMatchObject({ status: "failed", error: expect.stringMatching(/grille-tarifaire-2026\.pdf : .*scanné/) });
    });

    it("des métadonnées invalides → 'failed' (mêmes règles que l'en-tête d'un Markdown)", async () => {
      const { service, documents } = setup();
      await savePdf(documents, { metadata: { ...metadata, audience: "tout-le-monde" as DocumentMetadata["audience"] } });

      expect(await service.indexDocument(metadata.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/audience/) });
    });

    it("un PDF importé par le web et pas encore publié est indexé NON fiable, comme un Markdown", async () => {
      const { service, documents, chunks } = setup();
      await savePdf(documents, { origin: "upload" });

      await service.indexDocument(metadata.id);

      expect([...chunks.rows.values()].every((r) => r.chunk.trust === "untrusted")).toBe(true);
    });
  });
});