import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AuthContext, Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeEmbeddingProvider } from "../src/embeddings/fake-embedding-provider.js";
import { ForbiddenError } from "../src/errors.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { HybridSearchParams, ScoredChunk } from "../src/repositories/knowledge-chunk-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService } from "../src/services/ask-service.js";
import { SearchSandboxService, type ChunkSearches } from "../src/services/search-sandbox-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { Audience, KnowledgeChunk } from "../src/types/knowledge.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { StubRetriever } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

const chunk = (n: number, text = `Texte du chunk ${n}.`): KnowledgeChunk => ({
  id: `factura/cgv#${n}`,
  documentId: "factura/cgv",
  tenantId: "factura",
  audience: "public",
  trust: "trusted",
  title: "CGV",
  section: `Article ${n}`,
  text,
});

// Chaque recherche renvoie SES chunks et note ce qu'on lui a demandé : on teste le service, pas le SQL
// (le SQL des 3 recherches est déjà testé contre PostgreSQL dans knowledge-chunk-repository.db.test.ts).
class RecordingSearchRepository implements ChunkSearches {
  readonly seen: { mode: string; audiences: Audience[]; vector?: number[] }[] = [];
  async searchByText(_q: string, _t: string, audiences: Audience[]): Promise<ScoredChunk[]> {
    this.seen.push({ mode: "pgkeyword", audiences });
    return [{ chunk: chunk(1), score: 0.16 }];
  }
  async searchByVector(vector: number[], _m: string, _t: string, audiences: Audience[]): Promise<ScoredChunk[]> {
    this.seen.push({ mode: "pgvector", audiences, vector });
    return [{ chunk: chunk(2, "x".repeat(500)), score: 0.42 }, { chunk: chunk(1), score: 0.4 }];
  }
  async searchHybrid(params: HybridSearchParams): Promise<ScoredChunk[]> {
    this.seen.push({ mode: "hybrid", audiences: params.audiences, vector: params.vector });
    return [{ chunk: chunk(1), score: 0.032 }];
  }
}

const admin: AuthContext = { tenantId: "factura", userId: "admin-1", role: "admin" };
const filter = { tenantId: "factura", audiences: ["public", "internal"] as Audience[] };

describe("SearchSandboxService", () => {
  it("UN seul embedding pour les 3 recherches, résultats dans l'ordre keyword / vector / hybrid", async () => {
    const repository = new RecordingSearchRepository();
    const embeddings = new FakeEmbeddingProvider({ prélevé: [1, 0, 0] });
    const result = await new SearchSandboxService(repository, embeddings).compare(admin, "prélevé deux fois", filter);

    expect(embeddings.calls).toEqual([["prélevé deux fois"]]); // pas deux appels payés pour la même question
    expect(result.results.map((r) => r.mode)).toEqual(["pgkeyword", "pgvector", "hybrid"]);
    expect(repository.seen.find((s) => s.mode === "pgvector")?.vector).toEqual([1, 0, 0]);
    expect(repository.seen.find((s) => s.mode === "hybrid")?.vector).toEqual([1, 0, 0]);
    expect(result.embeddingModel).toBe("fake");
  });

  it("rang à partir de 1, extrait coupé à 240 caractères", async () => {
    const result = await new SearchSandboxService(new RecordingSearchRepository(), new FakeEmbeddingProvider({})).compare(
      admin,
      "q",
      filter,
    );
    const vector = result.results[1]!;
    expect(vector.hits.map((h) => [h.rank, h.id])).toEqual([[1, "factura/cgv#2"], [2, "factura/cgv#1"]]);
    expect(vector.hits[0]!.excerpt).toHaveLength(241); // 240 + « … »
  });

  it("refuse un non-admin AVANT de payer l'embedding", async () => {
    const embeddings = new FakeEmbeddingProvider({});
    const service = new SearchSandboxService(new RecordingSearchRepository(), embeddings);
    await expect(service.compare({ ...admin, role: "agent" }, "q", filter)).rejects.toBeInstanceOf(ForbiddenError);
    expect(embeddings.calls).toEqual([]);
  });
});

function buildApp() {
  const repository = new RecordingSearchRepository();
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(new StubRetriever([]), llm, llm),
    agentService: unusedAgentService(),
    searchSandboxService: new SearchSandboxService(repository, new FakeEmbeddingProvider({})),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
  return { app, repository };
}

async function as(role: Role) {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId: "factura", userId: `${role}-1`, role })}` };
}

describe("POST /knowledge/search-sandbox", () => {
  it("200 : les 3 moteurs, avec rangs, scores et durées", async () => {
    const { app } = buildApp();
    const res = await request(app).post("/knowledge/search-sandbox").set(await as("admin")).send({ query: "prélevé deux fois" });
    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(3);
    expect(res.body.results[2]).toMatchObject({ mode: "hybrid", hits: [{ rank: 1, id: "factura/cgv#1", score: 0.032 }] });
    expect(typeof res.body.embeddingMs).toBe("number");
  });

  it("scope public : « voir comme un client » ne cherche QUE dans l'audience public", async () => {
    const { app, repository } = buildApp();
    await request(app).post("/knowledge/search-sandbox").set(await as("admin")).send({ query: "q", scope: "public" });
    expect(repository.seen.map((s) => s.audiences)).toEqual([["public"], ["public"], ["public"]]);
  });

  it("403 pour un agent, 400 pour une question vide, 401 sans jeton", async () => {
    const { app } = buildApp();
    expect((await request(app).post("/knowledge/search-sandbox").set(await as("agent")).send({ query: "q" })).status).toBe(403);
    expect((await request(app).post("/knowledge/search-sandbox").set(await as("admin")).send({ query: "  " })).status).toBe(400);
    expect((await request(app).post("/knowledge/search-sandbox").send({ query: "q" })).status).toBe(401);
  });
});