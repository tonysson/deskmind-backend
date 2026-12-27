import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier } from "../src/auth/jwt.js";
import { createPool } from "../src/db/pool.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

function buildApp(isReady: () => Promise<boolean>) {
  const ticketService = new TicketService(new InMemoryTicketRepository([]));
  const llm = new FakeLlmProvider();
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier("secret-de-test-de-plus-de-32-caracteres"),
    logger: pino({ level: "silent" }),
    isReady,
  });
}

describe("8.1b : /ready et /health", () => {
  it("la base répond : prête (200)", async () => {
    const res = await request(buildApp(async () => true)).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready" });
  });

  it("la base ne répond pas : /ready dit 503, mais /health reste à 200", async () => {
    const app = buildApp(async () => false);
    expect((await request(app).get("/ready")).status).toBe(503);
    expect((await request(app).get("/health")).status).toBe(200);
  });
});

describe("8.1b : une connexion au repos qui casse", () => {
  it("prévient, sans arrêter le processus", async () => {
    const errors: Error[] = [];
    const pool = createPool("postgres://personne@localhost:1/rien", (err) => errors.push(err)); // aucune connexion n'est ouverte ici
    // Sans écouteur, emit("error") lancerait l'erreur : c'est exactement ce qui tuait l'API.
    expect(() => pool.emit("error", new Error("connexion coupée"), undefined as never)).not.toThrow();
    expect(errors).toHaveLength(1);
    await pool.end();
  });
});