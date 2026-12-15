import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { LlmError } from "../src/llm/llm-error.js";
import type { LlmStreamProvider } from "../src/llm/llm-provider.js";
import { NO_ANSWER } from "../src/prompts/ask.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService, NO_ANSWER_MESSAGE } from "../src/services/ask-service.js";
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
  section: "Article 7",
  text: "7.3. Double prélèvement : remboursement sous 10 jours ouvrés.",
};

function buildApp(streamer: LlmStreamProvider, retriever = new StubRetriever([cgv])) {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const llm = new FakeLlmProvider();
  const app = createApp({
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(retriever, llm, streamer),
     agentService: unusedAgentService(),
    approvalService: unusedApprovalService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
  return { app, retriever };
}

async function asAgent(tenantId = "factura") {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" })}` };
}

function parseSse(body: string) {
  return body
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice("data: ".length)));
}

describe("POST /ask", () => {
  it("cherche, puis streame la réponse, puis termine par done avec les citations vérifiées", async () => {
    const { app, retriever } = buildApp(new FakeLlmProvider(["Sous 10 jours ouvrés [factura/cgv#4]."]));

    const res = await request(app).post("/ask").set(await asAgent()).send({ question: "Prélevé deux fois ?" });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSse(res.text);
    expect(events.slice(0, 3).map((e) => e.status)).toEqual(["searching", "thinking", "writing"]);
    const streamed = events.filter((e) => e.type === "text_delta").map((e) => e.text).join("");
    expect(streamed).toBe("Sous 10 jours ouvrés [factura/cgv#4].");
    expect(events.at(-1)).toMatchObject({ type: "done", answered: true, citations: [{ chunkId: "factura/cgv#4" }] });
    // Le filtre vient du JETON : tenant du jeton, et un agent a droit aux documents internes.
    expect(retriever.filters).toEqual([{ tenantId: "factura", audiences: ["public", "internal"] }]);
  });

  it("scope public : la requête peut restreindre les sources, jamais les élargir", async () => {
    const { app, retriever } = buildApp(new FakeLlmProvider(["Sous 10 jours [factura/cgv#4]."]));

    await request(app).post("/ask").set(await asAgent()).send({ question: "Prélevé deux fois ?", scope: "public" });

    expect(retriever.filters).toEqual([{ tenantId: "factura", audiences: ["public"] }]);
  });

  it("n'affiche jamais le marqueur PAS_DE_REPONSE : le done porte le message propre", async () => {
    const { app } = buildApp(new FakeLlmProvider([NO_ANSWER]));

    const res = await request(app).post("/ask").set(await asAgent()).send({ question: "Recette de la tarte tatin ?" });

    expect(res.text).not.toContain(`"text":"${NO_ANSWER}`);
    const events = parseSse(res.text);
    expect(events.filter((e) => e.type === "text_delta")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "done", answered: false, answer: NO_ANSWER_MESSAGE });
  });

  it("retient le marqueur même coupé en plusieurs morceaux par le modèle", async () => {
    const split: LlmStreamProvider = {
      name: "split",
      async *stream() {
        yield { type: "text_delta", text: "PAS_" };
        yield { type: "text_delta", text: "DE_REP" };
        yield { type: "text_delta", text: "ONSE" };
        yield { type: "done", response: { text: NO_ANSWER, model: "fake", toolCalls: [], content: [], stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } };
      },
    };
    const res = await request(buildApp(split).app).post("/ask").set(await asAgent()).send({ question: "Météo ?" });

    const events = parseSse(res.text);
    expect(events.filter((e) => e.type === "text_delta")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "done", answered: false });
  });

  it("refuse une question vide avec un vrai 400, sans chercher ni appeler le LLM", async () => {
    const llm = new FakeLlmProvider();
    const { app, retriever } = buildApp(llm);

    const res = await request(app).post("/ask").set(await asAgent()).send({ question: "  " });

    expect(res.status).toBe(400);
    expect(retriever.filters).toHaveLength(0);
    expect(llm.calls).toHaveLength(0);
  });

  it("refuse un appel sans jeton (401)", async () => {
    const res = await request(buildApp(new FakeLlmProvider()).app).post("/ask").send({ question: "Prélevé deux fois ?" });

    expect(res.status).toBe(401);
  });

  it("transforme une panne du LLM en événement error, sans détail interne", async () => {
    const failing: LlmStreamProvider = {
      name: "failing",
      // eslint-disable-next-line require-yield
      async *stream() {
        throw new LlmError("overloaded", "529 overloaded_error request_id=req_123");
      },
    };
    const res = await request(buildApp(failing).app).post("/ask").set(await asAgent()).send({ question: "Prélevé deux fois ?" });

    expect(parseSse(res.text).at(-1)).toMatchObject({ type: "error" });
    expect(res.text).not.toContain("529");
  });
});