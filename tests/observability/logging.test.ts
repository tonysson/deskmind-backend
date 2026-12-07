import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../../src/auth/jwt.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { MeteredLlmProvider } from "../../src/llm/metered-llm-provider.js";
import { LlmCallLogger } from "../../src/observability/llm-call-logger.js";
import { InMemoryTicketRepository } from "../../src/repositories/ticket-repository.js";
import { TicketService } from "../../src/services/ticket-service.js";
import { TicketSummaryService } from "../../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../../src/services/ticket-summary-stream-service.js";
import { unusedAskService } from "../helpers/ask.js";
import { unusedAgentService } from "../helpers/agent.js";
import { unusedApprovalService } from "../helpers/approvals.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const PRIVATE_BODY = "Mon IBAN est FR76 1234 5678 9012";

// Un logger qui écrit dans un tableau au lieu de la console : on peut lire ce qui a été loggé.
function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino({ level: "info" }, { write: (msg: string) => lines.push(JSON.parse(msg)) });
  return { logger, lines };
}

async function setup() {
  const { logger, lines } = captureLogs();
  const tickets = new TicketService(
    new InMemoryTicketRepository([
      { id: "t1", tenantId: "acme", subject: "Remboursement", body: PRIVATE_BODY, status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
    ]),
  );
  const llm = new MeteredLlmProvider(new FakeLlmProvider(["Le client demande un remboursement."]), new LlmCallLogger(logger));
  const app = createApp({
    ticketService: tickets,
    agentService: unusedAgentService(),
    ticketSummaryService: new TicketSummaryService(tickets, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(tickets, new FakeLlmProvider()),
    approvalService: unusedApprovalService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger,
    askService: unusedAskService(),
  });
  const token = await signDevToken(SECRET, { tenantId: "acme", userId: "agent-7", role: "agent" });
  return { app, lines, auth: { Authorization: `Bearer ${token}` } };
}

describe("Logs de bout en bout", () => {
  it("renvoie un x-request-id et relie l'appel LLM à la requête HTTP", async () => {
    const { app, lines, auth } = await setup();

    const res = await request(app).post("/tickets/t1/summary").set(auth);
    const requestId = res.headers["x-request-id"];

    expect(requestId).toBeTruthy();
    const llmLine = lines.find((l) => l.event === "llm.call");
    const httpLine = lines.find((l) => l.event === "http.request");
    expect(llmLine).toMatchObject({ requestId, tenantId: "acme", userId: "agent-7", operation: "ticket.summary", ok: true });
    expect(httpLine).toMatchObject({ requestId, status: 200, path: "/tickets/t1/summary" });
  });

  it("réutilise un x-request-id propre envoyé par l'appelant", async () => {
    const { app } = await setup();
    const res = await request(app).get("/health").set("x-request-id", "front-abc-123");
    expect(res.headers["x-request-id"]).toBe("front-abc-123");
  });

  it("ne logge ni le contenu du ticket, ni le jeton", async () => {
    const { app, lines, auth } = await setup();

    await request(app).post("/tickets/t1/summary").set(auth);

    const allLogs = JSON.stringify(lines);
    expect(allLogs).not.toContain("IBAN");
    expect(allLogs).not.toContain(auth.Authorization.slice(7));
  });
});