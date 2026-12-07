import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAskService } from "./helpers/ask.js";  
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

function buildApp() {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  return createApp({
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    approvalService: unusedApprovalService(),
    tokenVerifier: new JwtTokenVerifier("secret-de-test-de-plus-de-32-caracteres"),
    logger: pino({ level: "silent" }),
    corsOrigins: ["http://localhost:5173"],
  });
}

describe("CORS", () => {
  it("autorise le front déclaré (requête de pré-vérification)", async () => {
    const res = await request(buildApp())
      .options("/tickets")
      .set("Origin", "http://localhost:5173")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "authorization");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  it("n'autorise pas un site inconnu", async () => {
    const res = await request(buildApp())
      .options("/tickets")
      .set("Origin", "https://site-pirate.example")
      .set("Access-Control-Request-Method", "GET");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});