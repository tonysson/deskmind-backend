import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { AddressInfo } from "node:net";
import { pino } from "pino";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { searchKnowledgeTool } from "../../src/agent/tools/search-knowledge.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { createApp } from "../../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../../src/auth/jwt.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { memoryRateLimiters } from "../../src/middlewares/rate-limit.js";
import { InMemoryTicketRepository } from "../../src/repositories/ticket-repository.js";
import type { SearchFilter } from "../../src/retrieval/retriever.js";
import { TicketService } from "../../src/services/ticket-service.js";
import { TicketSummaryService } from "../../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "../helpers/agent.js";
import { unusedApprovalService } from "../helpers/approvals.js";
import { unusedAskService } from "../helpers/ask.js";

const SECRET = "un-secret-de-test-assez-long-pour-hs256";
const logger = pino({ level: "silent" });
const closers: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function buildApp(userPoints = 100) {
  const filters: SearchFilter[] = [];
  const retriever = {
    mode: "stub",
    search: async (_query: string, filter: SearchFilter) => {
      filters.push(filter);
      return [];
    },
  };
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    mcpTools: new ToolRegistry([searchKnowledgeTool(retriever)], { logger }),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    rateLimiters: memoryRateLimiters({ userPoints, tenantPoints: 1000, windowSeconds: 60 }),
    logger,
  });
  return { app, filters };
}

const tokenFor = (tenantId: string) => signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" });

async function connect(url: URL, tenantId: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const headers = { Authorization: `Bearer ${await tokenFor(tenantId)}` };
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  closers.push(() => client.close());
  return client;
}

describe("/mcp", () => {
  it("sans jeton : 401", async () => {
    const res = await request(buildApp().app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });

  it("deux clients en même temps : chacun cherche chez SON tenant", async () => {
    const { app, filters } = buildApp();
    const server = app.listen(0);
    closers.push(() => void server.close());
    const url = new URL(`http://localhost:${(server.address() as AddressInfo).port}/mcp`);
    const [factura, stocky] = await Promise.all([connect(url, "factura"), connect(url, "stocky")]);

    expect((await factura.listTools()).tools.map((t) => t.name)).toEqual(["searchKnowledge"]);
    const call = { name: "searchKnowledge", arguments: { query: "remboursement" } };
    await Promise.all([factura.callTool(call), stocky.callTool(call)]);
    expect(filters.map((f) => f.tenantId).sort()).toEqual(["factura", "stocky"]);
  });

  it("au-delà de la limite de débit : 429", async () => {
    const { app } = buildApp(1);
    const headers = { Authorization: `Bearer ${await tokenFor("factura")}` };
    await request(app).get("/mcp").set(headers);
    expect((await request(app).get("/mcp").set(headers)).status).toBe(429);
  });
});