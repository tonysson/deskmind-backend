import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService } from "../src/services/ask-service.js";
import { KnowledgeDocumentService } from "../src/services/knowledge-document-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { StubRetriever } from "./helpers/ask.js";
import { InMemoryDocumentRepository, RecordingQueue } from "./helpers/knowledge.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

const markdown = (tenant = "factura", id = `${tenant}/tarifs`) => `---
id: ${id}
tenant: ${tenant}
title: Tarifs
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-09-15
---

# Tarifs

15 € par mois.
`;

function buildApp() {
  const documents = new InMemoryDocumentRepository();
  const queue = new RecordingQueue();
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(new StubRetriever([]), llm, llm),
    agentService: unusedAgentService(),
    knowledgeDocumentService: new KnowledgeDocumentService(documents, queue, pino({ level: "silent" })),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
  return { app, documents, queue };
}

async function as(userId: string, role: Role = "admin", tenantId = "factura") {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId, role })}` };
}

const upload = async (app: ReturnType<typeof buildApp>["app"], content: string, name = "tarifs.md", userId = "admin-1") =>
  request(app).post("/knowledge/documents").set(await as(userId)).attach("file", Buffer.from(content), name);

describe("POST /knowledge/documents (import)", () => {
  it("202 : le document est enregistré NON fiable, mis en file, et la réponse part tout de suite", async () => {
    const { app, queue } = buildApp();

    const res = await upload(app, markdown());

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ queued: true, document: { id: "factura/tarifs", status: "queued", publication: "pending_review" } });
    expect(res.body.document).not.toHaveProperty("content");
    expect(queue.enqueued).toEqual(["factura/tarifs"]);
  });

  it("200 : le MÊME fichier réimporté n'est pas remis en file", async () => {
    const { app, queue } = buildApp();
    await upload(app, markdown());

    const res = await upload(app, markdown());

    expect(res.status).toBe(200);
    expect(res.body.queued).toBe(false);
    expect(queue.enqueued).toHaveLength(1);
  });

  it("403 pour un non-admin", async () => {
    const { app } = buildApp();

    const res = await request(app).post("/knowledge/documents").set(await as("agent-1", "agent")).attach("file", Buffer.from(markdown()), "tarifs.md");

    expect(res.status).toBe(403);
  });

  it("400 : un document d'un AUTRE tenant (le tenant vient du jeton, pas du fichier)", async () => {
    const { app, queue } = buildApp();

    const res = await upload(app, markdown("stocky"));

    expect(res.status).toBe(400);
    expect(queue.enqueued).toEqual([]);
  });

  it("400 tout de suite (pas 2 minutes plus tard) : en-tête invalide, ou fichier qui n'est pas du Markdown", async () => {
    const { app } = buildApp();

    expect((await upload(app, "pas d'en-tête")).status).toBe(400);
    expect((await upload(app, markdown(), "tarifs.pdf")).status).toBe(400);
  });

  it("413 : fichier trop volumineux, coupé pendant la réception", async () => {
    const { app } = buildApp();

    const res = await upload(app, markdown() + "x".repeat(2 * 1024 * 1024));

    expect(res.status).toBe(413);
  });
});

describe("POST /knowledge/documents/:id/publish (4 yeux)", () => {
  async function indexedUpload() {
    const built = buildApp();
    await upload(built.app, markdown());
    const row = await built.documents.findById("factura/tarifs");
    await built.documents.markIndexed("factura/tarifs", row!.contentHash, 1); // comme si le worker était passé
    return built;
  }
  const publishUrl = `/knowledge/documents/${encodeURIComponent("factura/tarifs")}/publish`;

  it("403 pour celui qui a importé ; et la liste ne lui propose pas le bouton", async () => {
    const { app } = await indexedUpload();

    const res = await request(app).post(publishUrl).set(await as("admin-1"));
    const list = await request(app).get("/knowledge/documents").set(await as("admin-1"));

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/4 yeux/);
    expect(list.body.items[0]).toMatchObject({ publication: "pending_review", canPublish: false });
  });

  it("200 pour un AUTRE admin : publié, et remis en file pour être réindexé fiable", async () => {
    const { app, queue } = await indexedUpload();

    const res = await request(app).post(publishUrl).set(await as("admin-2"));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ publication: "published", publishedBy: "admin-2", status: "queued" });
    expect(queue.enqueued).toEqual(["factura/tarifs", "factura/tarifs"]);
  });

  it("409 si le document n'est pas encore indexé", async () => {
    const { app } = buildApp();
    await upload(app, markdown());

    const res = await request(app).post(publishUrl).set(await as("admin-2"));

    expect(res.status).toBe(409);
  });

  it("404 pour un admin d'un autre tenant (on ne révèle pas que le document existe)", async () => {
    const { app } = await indexedUpload();

    const res = await request(app).post(publishUrl).set(await as("admin-9", "admin", "stocky"));

    expect(res.status).toBe(404);
  });
});

describe("GET et DELETE /knowledge/documents", () => {
  it("la liste ne montre que le tenant du jeton ; DELETE retire le document", async () => {
    const { app } = buildApp();
    await upload(app, markdown());
    const url = `/knowledge/documents/${encodeURIComponent("factura/tarifs")}`;

    expect((await request(app).get("/knowledge/documents").set(await as("admin-9", "admin", "stocky"))).body).toMatchObject({
      items: [],
      nextCursor: null,
      counts: { total: 0 },
    });
    expect((await request(app).delete(url).set(await as("admin-2"))).status).toBe(204);
    expect((await request(app).get(url).set(await as("admin-2"))).status).toBe(404);
  });
});

describe("GET /knowledge/documents : pagination et filtres (5.2d)", () => {
  async function threeUploads() {
    const built = buildApp();
    for (const name of ["a", "b", "c"]) await upload(built.app, markdown("factura", `factura/${name}`), `${name}.md`);
    return built;
  }

  it("pagine par curseur : 2 puis 1, sans doublon ni oubli, et les compteurs portent sur tout le tenant", async () => {
    const { app } = await threeUploads();
    const auth = await as("admin-2");

    const first = await request(app).get("/knowledge/documents?limit=2").set(auth);
    const second = await request(app).get(`/knowledge/documents?limit=2&after=${first.body.nextCursor}`).set(auth);

    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    expect(first.body.counts).toEqual({ total: 3, inProgress: 3, failed: 0, pendingReview: 3 });
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    const ids = [...first.body.items, ...second.body.items].map((d: { id: string }) => d.id);
    expect(new Set(ids)).toEqual(new Set(["factura/a", "factura/b", "factura/c"]));
  });

  it("filtre côté serveur : failed et published ne renvoient rien ici, pending_review renvoie les 3", async () => {
    const { app } = await threeUploads();
    const auth = await as("admin-2");

    expect((await request(app).get("/knowledge/documents?filter=failed").set(auth)).body.items).toEqual([]);
    expect((await request(app).get("/knowledge/documents?filter=published").set(auth)).body.items).toEqual([]);
    expect((await request(app).get("/knowledge/documents?filter=pending_review").set(auth)).body.items).toHaveLength(3);
  });

  it("5.2e : before= revient à la page précédente ; q= cherche ; total et offset suivent", async () => {
    const { app } = await threeUploads();
    const auth = await as("admin-2");

    const first = await request(app).get("/knowledge/documents?limit=2").set(auth);
    const second = await request(app).get(`/knowledge/documents?limit=2&after=${first.body.nextCursor}`).set(auth);
    const back = await request(app).get(`/knowledge/documents?limit=2&before=${second.body.prevCursor}`).set(auth);
    const search = await request(app).get("/knowledge/documents?q=factura/b").set(auth);

    expect(first.body).toMatchObject({ total: 3, offset: 0, prevCursor: null });
    expect(second.body).toMatchObject({ total: 3, offset: 2 });
    expect(back.body.items.map((d: { id: string }) => d.id)).toEqual(first.body.items.map((d: { id: string }) => d.id));
    expect(search.body).toMatchObject({ total: 1, items: [{ id: "factura/b" }] });
  });

  it("400 pour un curseur inventé, une limite hors bornes ou un filtre inconnu", async () => {
    const { app } = buildApp();
    const auth = await as("admin-2");

    expect((await request(app).get("/knowledge/documents?after=abc").set(auth)).status).toBe(400);
    expect((await request(app).get("/knowledge/documents?after=a&before=b").set(auth)).status).toBe(400);
    expect((await request(app).get("/knowledge/documents?limit=1000").set(auth)).status).toBe(400);
    expect((await request(app).get("/knowledge/documents?filter=hack").set(auth)).status).toBe(400);
  });
});