import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService } from "../src/services/ask-service.js";
import { KnowledgeSourceService, type KnowledgeChunkReader } from "../src/services/knowledge-source-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { KnowledgeChunk } from "../src/types/knowledge.js";
import { StubRetriever } from "./helpers/ask.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

const cgv: KnowledgeChunk = {
  id: "factura/cgv#4",
  documentId: "factura/cgv",
  tenantId: "factura",
  audience: "public",
  trust: "trusted",
  title: "CGV",
  section: "Article 7 > 7.3 Double prélèvement",
  text: "Remboursement sous 10 jours ouvrés.",
};

// Un faux lecteur qui applique le même filtre que la requête SQL (tenant + audience) : on teste la ROUTE ici,
// le SQL est testé contre un vrai PostgreSQL dans knowledge-chunk-repository.db.test.ts.
class InMemoryChunkReader implements KnowledgeChunkReader {
  readonly calls: { id: string; tenantId: string; audiences: string[] }[] = [];
  constructor(private readonly chunks: KnowledgeChunk[]) {}
  async findById(id: string, tenantId: string, audiences: KnowledgeChunk["audience"][]) {
    this.calls.push({ id, tenantId, audiences });
    return this.chunks.find((c) => c.id === id && c.tenantId === tenantId && audiences.includes(c.audience)) ?? null;
  }
}

function buildApp(reader = new InMemoryChunkReader([cgv])) {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(new StubRetriever([]), llm, llm),
    agentService: unusedAgentService(),
    knowledgeSourceService: new KnowledgeSourceService(reader),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
  return { app, reader };
}

async function auth(tenantId = "factura") {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" })}` };
}

const url = (id: string) => `/knowledge/chunks/${encodeURIComponent(id)}`;

describe("GET /knowledge/chunks/:chunkId", () => {
  it("renvoie l'extrait d'une source du tenant, id encodé dans l'URL (/ et #)", async () => {
    const { app } = buildApp();
    const res = await request(app).get(url("factura/cgv#4")).set(await auth());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: "factura/cgv#4", title: "CGV", section: "Article 7 > 7.3 Double prélèvement", audience: "public", text: "Remboursement sous 10 jours ouvrés." });
  });

  it("le tenant et les audiences viennent du JETON, jamais de l'URL", async () => {
    const { app, reader } = buildApp();
    await request(app).get(url("factura/cgv#4")).set(await auth("stocky"));
    expect(reader.calls).toEqual([{ id: "factura/cgv#4", tenantId: "stocky", audiences: ["public", "internal"] }]);
  });

  it("répond 404, sans rien révéler, pour la source d'un autre tenant ou un id inconnu", async () => {
    const { app } = buildApp();
    for (const [id, tenant] of [["factura/cgv#4", "stocky"], ["factura/inconnu#0", "factura"]] as const) {
      const res = await request(app).get(url(id)).set(await auth(tenant));
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Source introuvable" });
    }
  });

  it("exige un jeton", async () => {
    const { app } = buildApp();
    expect((await request(app).get(url("factura/cgv#4"))).status).toBe(401);
  });
});