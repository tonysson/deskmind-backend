import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { LlmError } from "../src/llm/llm-error.js";
import type { LlmStreamProvider } from "../src/llm/llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAskService } from "./helpers/ask.js";  
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

function buildApp(streamer: LlmStreamProvider) {
  const ticketService = new TicketService(
    new InMemoryTicketRepository([
      { id: "t1", tenantId: "acme", subject: "Facture en double", body: "Prélevé deux fois", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
    ]),
  );
  return createApp({
    ticketService,
    agentService: unusedAgentService(),
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, streamer),
    tokenVerifier: new JwtTokenVerifier(SECRET),
     approvalService: unusedApprovalService(),
    logger: pino({ level: "silent" }),
    askService: unusedAskService(),
  });
}

async function as(tenantId: string) {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" })}` };
}

// Transforme le corps SSE ("data: {...}\n\n" répété) en tableau d'événements.
function parseSse(body: string) {
  return body
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice("data: ".length)));
}

describe("POST /tickets/:id/summary/stream", () => {
  it("envoie le statut, le texte morceau par morceau, puis done", async () => {
    const res = await request(buildApp(new FakeLlmProvider(["Le client signale un double prélèvement."])))
      .post("/tickets/t1/summary/stream")
      .set(await as("acme"));

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");

    const events = parseSse(res.text);
    expect(events[0]).toEqual({ type: "status", status: "thinking" });
    expect(events[1]).toEqual({ type: "status", status: "writing" });
    const text = events.filter((e) => e.type === "text_delta").map((e) => e.text).join("");
    expect(text).toBe("Le client signale un double prélèvement.");
    expect(events.at(-1)).toEqual({ type: "done", ticketId: "t1", model: "fake" });
  });

  it("renvoie un vrai 404 (pas de flux) pour le ticket d'un autre tenant, sans appeler le LLM", async () => {
    const llm = new FakeLlmProvider();
    const res = await request(buildApp(llm)).post("/tickets/t1/summary/stream").set(await as("globex"));

    expect(res.status).toBe(404);
    expect(llm.calls).toHaveLength(0);
  });

  it("transforme une panne en cours de flux en événement error, sans détail interne", async () => {
    const failing: LlmStreamProvider = {
      name: "failing",
      async *stream() {
        yield { type: "text_delta", text: "Le client " };
        throw new LlmError("overloaded", "529 overloaded_error request_id=req_123");
      },
    };
    const res = await request(buildApp(failing)).post("/tickets/t1/summary/stream").set(await as("acme"));

    const events = parseSse(res.text);
    expect(res.status).toBe(200); // le 200 était déjà parti
    expect(events.at(-1)).toMatchObject({ type: "error" });
    expect(res.text).not.toContain("529");
  });

  it("refuse une réponse coupée par max_tokens, même déjà partiellement affichée", async () => {
    const truncated: LlmStreamProvider = {
      name: "truncated",
      async *stream() {
        yield { type: "text_delta", text: "Le client signale un dou" };
        yield { type: "done", response: { text: "Le client signale un dou", model: "fake", toolCalls: [], content: [], stopReason: "max_tokens", usage: { inputTokens: 10, outputTokens: 5 } } };
      },
    };
    const res = await request(buildApp(truncated)).post("/tickets/t1/summary/stream").set(await as("acme"));

    expect(parseSse(res.text).at(-1)).toMatchObject({ type: "error" });
  });
});