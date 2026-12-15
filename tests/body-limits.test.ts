import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAskService } from "./helpers/ask.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "un-secret-de-test-assez-long-pour-hs256";

function buildApp() {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(), // lève une erreur si on l'appelle : le refus arrive AVANT
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
}

async function headers() {
  const token = await signDevToken(SECRET, { tenantId: "factura", userId: "agent-1", role: "agent" });
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("taille et format du corps HTTP (3.7g)", () => {
  it("un corps de plus de 32 Ko : 413, pas 500", async () => {
    const res = await request(buildApp()).post("/ask").set(await headers()).send(JSON.stringify({ question: "x".repeat(40_000) }));
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: "Requête trop volumineuse" });
  });

  it("un JSON mal formé : 400, pas 500", async () => {
    const res = await request(buildApp()).post("/ask").set(await headers()).send("{oups");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "JSON invalide" });
  });

  it("une question de 5 000 caractères (sous 32 Ko) : 400 par zod, avant tout appel", async () => {
    const res = await request(buildApp()).post("/ask").set(await headers()).send({ question: "x".repeat(5000) });
    expect(res.status).toBe(400);
  });
});