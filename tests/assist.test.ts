import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "../src/agent/tools/tool.js";
import { ToolRegistry } from "../src/agent/tools/tool-registry.js";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider, type FakeTurn } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AgentService } from "../src/services/agent-service.js";
import type { TicketAttachmentService } from "../src/services/ticket-attachment-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { ImageFacts } from "../src/types/image-facts.js";
import { unusedAskService } from "./helpers/ask.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const silent = pino({ level: "silent" });

// Un outil qui renvoie le contexte qu'il a reçu : on vérifie qu'il vient du jeton et du ticket.
const whoAmI = defineTool({
  name: "whoAmI",
  description: "Contexte",
  args: z.object({}),
  execute: async (_a, ctx) => ({ tenantId: ctx.tenantId, userId: ctx.userId, customerId: ctx.customerId }),
});

function buildApp(turns: FakeTurn[], captures?: (ImageFacts | null)[]) {
  const ticketService = new TicketService(
    new InMemoryTicketRepository([
      { id: "f1", tenantId: "factura", customerId: "CUS-0042", subject: "Prélevé deux fois", body: "Remboursez-moi", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
    ]),
  );
  const llm = new FakeLlmProvider(turns);
  const agentService = new AgentService(llm, new ToolRegistry([whoAmI], { logger: silent }), { logger: silent, today: () => "2026-11-28" });
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService,
    ...(captures ? { ticketAttachmentService: { allFacts: async () => captures } as unknown as TicketAttachmentService } : {}),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: silent,
  });
  return { app, llm };
}

async function as(tenantId: string) {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" })}` };
}

function parseSse(body: string) {
  return body
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice("data: ".length)));
}

describe("POST /tickets/:id/assist", () => {
  it("raconte la boucle en SSE : statut, appel d'outil, résultat, puis done", async () => {
    const { app, llm } = buildApp([{ toolCalls: [{ id: "c1", name: "whoAmI", input: { customerId: "CUS-0007" } }] }, "Réponse proposée"]);

    const res = await request(app).post("/tickets/f1/assist").set(await as("factura"));

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSse(res.text);
    expect(events.map((e) => e.type)).toEqual(["status", "tool_call", "tool_result", "status", "done"]);
    // Le client vient du TICKET et l'utilisateur du JETON, même si le modèle a glissé un autre customerId.
    expect(JSON.parse(events[2].output)).toEqual({ tenantId: "factura", userId: "agent-1", customerId: "CUS-0042" });
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "answered", answer: "Réponse proposée", turns: 2 });
    // Le modèle reçoit le sujet et le corps du ticket.
    expect(llm.calls[0]?.messages[0]?.content).toBe("Prélevé deux fois\n\nRemboursez-moi");
  });

  it("9.2c : donne à l'agent ce qui a été lu dans les captures, et dit laquelle est illisible", async () => {
    const facts = { description: "Un export en erreur.", screen: null, errorMessage: "L'export a échoué", errorCode: "PDF_RENDER_TIMEOUT", references: [] };
    const { app, llm } = buildApp(["Réponse"], [facts, null]);

    await request(app).post("/tickets/f1/assist").set(await as("factura"));

    const message = llm.calls[0]?.messages[0]?.content;
    expect(message).toMatch(/^Prélevé deux fois\n\nRemboursez-moi\n\n<captures>/);
    expect(message).toContain("- code d'erreur : PDF_RENDER_TIMEOUT");
    expect(message).not.toContain("- écran"); // un champ null n'apparaît pas
    expect(message).toContain("Capture 2 : illisible");
  });

  it("répond 404 (et pas un flux) pour le ticket d'un autre tenant", async () => {
    const { app, llm } = buildApp(["jamais appelé"]);

    const res = await request(app).post("/tickets/f1/assist").set(await as("stocky"));

    expect(res.status).toBe(404);
    expect(llm.calls).toHaveLength(0);
  });

  it("exige un jeton", async () => {
    const { app } = buildApp([]);

    expect((await request(app).post("/tickets/f1/assist")).status).toBe(401);
  });
});