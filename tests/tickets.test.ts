import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { NotFoundError } from "../src/errors.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { LlmError } from "../src/llm/llm-error.js";
import type { LlmProvider, LlmStreamProvider } from "../src/llm/llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { Ticket } from "../src/types/ticket.js";
import { unusedAskService } from "./helpers/ask.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

function makeTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "t1",
    tenantId: "acme",
    subject: "Facture en double",
    body: "Prélevé deux fois",
    status: "open",
    priority: null,
    createdAt: "2026-11-28T09:00:00Z",
    ...overrides,
  };
}

function buildApp(tickets: Ticket[] = [], llm: LlmProvider = new FakeLlmProvider(), streamer: LlmStreamProvider = new FakeLlmProvider()) {
  const ticketService = new TicketService(new InMemoryTicketRepository(tickets));
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, streamer),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
}

// En-tête Authorization pour un utilisateur du tenant donné.
async function as(tenantId: string) {
  const token = await signDevToken(SECRET, { tenantId, userId: "agent-1", role: "agent" });
  return { Authorization: `Bearer ${token}` };
}

describe("TicketService (sans HTTP)", () => {
  it("lance NotFoundError pour un ticket d'un autre tenant", async () => {
    const service = new TicketService(new InMemoryTicketRepository([makeTicket()]));
    await expect(service.get("globex", "t1")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("API /tickets", () => {
  it("GET /health répond 200 sans authentification", async () => {
    const res = await request(buildApp()).get("/health");
    expect(res.status).toBe(200);
  });

  it("ne liste que les tickets du tenant du jeton", async () => {
    const app = buildApp([makeTicket({ id: "t1", tenantId: "acme" }), makeTicket({ id: "t2", tenantId: "globex" })]);
    const res = await request(app).get("/tickets").set(await as("acme"));
    expect(res.status).toBe(200);
    expect(res.body.items.map((t: Ticket) => t.id)).toEqual(["t1"]);
    expect(res.body).toMatchObject({ total: 1, nextCursor: null });
  });

  it("5.2d-3 : pagine du plus récent au plus ancien, sans doublon ni trou", async () => {
    // 5 tickets, dont deux à la MÊME heure (t3 et t4) : l'id doit les départager.
    const app = buildApp([
      makeTicket({ id: "t1", createdAt: "2026-11-28T09:00:00Z" }),
      makeTicket({ id: "t2", createdAt: "2026-11-28T10:00:00Z" }),
      makeTicket({ id: "t3", createdAt: "2026-11-28T11:00:00Z" }),
      makeTicket({ id: "t4", createdAt: "2026-11-28T11:00:00Z" }),
      makeTicket({ id: "t5", createdAt: "2026-11-28T12:00:00Z" }),
    ]);
    const headers = await as("acme");

    const p1 = await request(app).get("/tickets?limit=2").set(headers);
    const p2 = await request(app).get(`/tickets?limit=2&after=${p1.body.nextCursor}`).set(headers);
    const p3 = await request(app).get(`/tickets?limit=2&after=${p2.body.nextCursor}`).set(headers);

    const ids = (res: { body: { items: Ticket[] } }) => res.body.items.map((t) => t.id);
    expect([ids(p1), ids(p2), ids(p3)]).toEqual([["t5", "t4"], ["t3", "t2"], ["t1"]]);
    expect(p1.body.total).toBe(5);
    expect(p3.body.nextCursor).toBeNull();
  });

  it("5.2d-3 : refuse un curseur abîmé et une limite hors bornes (400)", async () => {
    const app = buildApp([makeTicket()]);
    expect((await request(app).get("/tickets?after=pas-un-curseur").set(await as("acme"))).status).toBe(400);
    expect((await request(app).get("/tickets?limit=1000").set(await as("acme"))).status).toBe(400);
  });

  it("renvoie 404 pour le ticket d'un autre tenant", async () => {
    const res = await request(buildApp([makeTicket()])).get("/tickets/t1").set(await as("globex"));
    expect(res.status).toBe(404);
  });
});

describe("Authentification", () => {
  it("renvoie 401 sans jeton", async () => {
    const res = await request(buildApp()).get("/tickets");
    expect(res.status).toBe(401);
  });

  it("renvoie 401 pour un jeton signé avec un autre secret (falsifié)", async () => {
    const forged = await signDevToken("un-autre-secret-de-plus-de-32-caracteres", { tenantId: "acme", userId: "pirate", role: "admin" });
    const res = await request(buildApp()).get("/tickets").set("Authorization", `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it("renvoie 401 pour un jeton expiré", async () => {
    const expired = await signDevToken(SECRET, { tenantId: "acme", userId: "agent-1", role: "agent" }, "-1m");
    const res = await request(buildApp()).get("/tickets").set("Authorization", `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it("ignore l'ancien en-tête x-tenant-id : seul le jeton compte", async () => {
    const app = buildApp([makeTicket({ id: "t2", tenantId: "globex" })]);
    const res = await request(app).get("/tickets").set(await as("acme")).set("x-tenant-id", "globex");
    expect(res.body.items).toEqual([]);
  });
});

describe("POST /tickets/:id/summary", () => {
  it("renvoie le résumé produit par le LLM", async () => {
    const llm = new FakeLlmProvider(["Le client signale un double prélèvement."]);
    const res = await request(buildApp([makeTicket()], llm)).post("/tickets/t1/summary").set(await as("acme"));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ticketId: "t1", summary: "Le client signale un double prélèvement.", model: "fake" });
  });

  it("renvoie 503 avec un message neutre si le LLM est en panne", async () => {
    const broken: LlmProvider = {
      name: "broken",
      complete: async () => {
        throw new LlmError("overloaded", "529 overloaded_error request_id=req_123");
      },
    };
    const res = await request(buildApp([makeTicket()], broken)).post("/tickets/t1/summary").set(await as("acme"));

    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain("529");
  });
});