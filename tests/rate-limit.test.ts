import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { memoryRateLimiters, type RateLimitConfig } from "../src/middlewares/rate-limit.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService } from "../src/services/ask-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { StubRetriever } from "./helpers/ask.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "un-secret-de-test-assez-long-pour-hs256";

// Une API avec des limites MINUSCULES, pour les atteindre en quelques requêtes.
// La recherche ne trouve rien : /ask répond sans appeler le LLM (rapide et gratuit).
function buildApp(config: Partial<RateLimitConfig>) {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(new StubRetriever([]), llm, llm),
    agentService: unusedAgentService(), // lève une erreur si on l'appelle : prouve que le 429 arrive AVANT
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
    rateLimiters: memoryRateLimiters({ userPoints: 100, tenantPoints: 100, windowSeconds: 60, ...config }),
  });
}

async function as(userId: string, tenantId = "factura") {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId, role: "agent" })}` };
}

const ask = (app: ReturnType<typeof buildApp>, headers: Record<string, string>) =>
  request(app).post("/ask").set(headers).send({ question: "Délai de remboursement ?" });

describe("limite de débit (RT-20)", () => {
  it("au-delà de la limite d'un utilisateur : 429 avec Retry-After", async () => {
    const app = buildApp({ userPoints: 2 });
    const agent1 = await as("agent-1");

    expect((await ask(app, agent1)).status).toBe(200);
    expect((await ask(app, agent1)).status).toBe(200);
    const refused = await ask(app, agent1);

    expect(refused.status).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.body.error).toMatch(/Trop de demandes/);
  });

  it("un utilisateur qui abuse ne bloque pas ses collègues", async () => {
    const app = buildApp({ userPoints: 1 });
    await ask(app, await as("agent-1"));

    expect((await ask(app, await as("agent-1"))).status).toBe(429);
    expect((await ask(app, await as("agent-2"))).status).toBe(200);
  });

  it("la limite du tenant compte TOUS ses utilisateurs, sans toucher les autres tenants", async () => {
    const app = buildApp({ userPoints: 10, tenantPoints: 2 });
    await ask(app, await as("agent-1"));
    await ask(app, await as("agent-2"));

    expect((await ask(app, await as("agent-3"))).status).toBe(429);
    expect((await ask(app, await as("agent-1", "stocky"))).status).toBe(200);
  });

  it("l'agent coûte 5 points : refusé AVANT d'appeler le LLM", async () => {
    const app = buildApp({ userPoints: 4 });

    const res = await request(app).post("/tickets/f1/assist").set(await as("agent-1"));

    expect(res.status).toBe(429); // unusedAgentService n'a pas été appelé, sinon ce serait une 500
  });

  it("les lectures ne coûtent rien", async () => {
    const app = buildApp({ userPoints: 1 });
    const headers = await as("agent-1");

    for (let i = 0; i < 3; i++) expect((await request(app).get("/tickets").set(headers)).status).toBe(200);
  });

  it("sans jeton : 401, pas 429 (on authentifie AVANT de compter)", async () => {
    const app = buildApp({ userPoints: 1 });

    expect((await request(app).post("/ask").send({ question: "?" })).status).toBe(401);
  });
});