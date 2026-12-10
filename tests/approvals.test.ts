import { pino } from "pino";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { ApprovalService } from "../src/services/approval-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { NewApprovalRequest } from "../src/types/approval.js";
import { unusedAgentService } from "./helpers/agent.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const silent = pino({ level: "silent" });

// AG-01 : 106,80 € → team lead. Demandée par agent-1 (l'agent qui a lancé l'assistant).
const ag01: NewApprovalRequest = {
  tenantId: "factura",
  ticketId: "f1",
  customerId: "CUS-0042",
  kind: "refund",
  invoiceId: "INV-2026-00097",
  reason: "double_charge",
  amountHtCents: 8900,
  vatCents: 1780,
  amountTtcCents: 10680,
  rule: "CGV 7.3",
  explanation: "Doublon de INV-2026-00096",
  requiredLevel: "team_lead",
  requestedBy: "agent-1",
};

let approvals: InMemoryApprovalRequestRepository;
let app: ReturnType<typeof createApp>;
let id: string;

beforeEach(async () => {
  approvals = new InMemoryApprovalRequestRepository();
  id = (await approvals.create(ag01)).request.id;
  const ticketService = new TicketService(new InMemoryTicketRepository([]));
  const llm = new FakeLlmProvider();
  app = createApp({
    approvalService: new ApprovalService(approvals, silent),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: silent,
  });
});

async function as(userId: string, role: Role, tenantId = "factura") {
  return { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId, role })}` };
}

describe("GET /approvals", () => {
  it("liste les demandes du tenant, avec canDecide selon le rôle du jeton", async () => {
    const asAgent = await request(app).get("/approvals?status=pending").set(await as("agent-1", "agent"));
    const asLead = await request(app).get("/approvals?status=pending").set(await as("lead-1", "team_lead"));

    expect(asAgent.status).toBe(200);
    expect(asAgent.body).toMatchObject([{ id, amountTtcCents: 10680, canDecide: false }]);
    expect(asLead.body).toMatchObject([{ id, canDecide: true }]);
  });

  it("un autre tenant ne voit rien", async () => {
    const res = await request(app).get("/approvals").set(await as("lead-9", "team_lead", "acme"));
    expect(res.body).toEqual([]);
  });

  it("refuse un filtre de statut inconnu (400)", async () => {
    const res = await request(app).get("/approvals?status=paid").set(await as("lead-1", "team_lead"));
    expect(res.status).toBe(400);
  });
});

describe("POST /approvals/:id/approve et /reject", () => {
  it("un team lead approuve : 200, la décision est enregistrée", async () => {
    const res = await request(app).post(`/approvals/${id}/approve`).set(await as("lead-1", "team_lead")).send({ note: "Doublon vérifié" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "approved", decidedBy: "lead-1", decisionNote: "Doublon vérifié", canDecide: false });
  });

  it("un agent ne peut pas approuver au-dessus de 100 € (403)", async () => {
    const res = await request(app).post(`/approvals/${id}/approve`).set(await as("agent-2", "agent"));

    expect(res.status).toBe(403);
    expect(approvals.saved[0]?.status).toBe("pending");
  });

  it("admin n'est pas dans la chaîne d'approbation (403)", async () => {
    const res = await request(app).post(`/approvals/${id}/approve`).set(await as("admin-1", "admin"));
    expect(res.status).toBe(403);
  });

  it("on ne valide pas sa propre demande (403)", async () => {
    const own = (await approvals.create({ ...ag01, invoiceId: "INV-2026-00001", requestedBy: "lead-1" })).request.id;

    const res = await request(app).post(`/approvals/${own}/approve`).set(await as("lead-1", "team_lead"));

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/propre demande/);
  });

  it("une demande déjà tranchée renvoie 409", async () => {
    await request(app).post(`/approvals/${id}/approve`).set(await as("lead-1", "team_lead"));
    const again = await request(app).post(`/approvals/${id}/reject`).set(await as("head-1", "head_of_support")).send({ note: "Trop tard" });

    expect(again.status).toBe(409);
  });

  it("la demande d'un autre tenant est introuvable (404, pas 403)", async () => {
    const res = await request(app).post(`/approvals/${id}/approve`).set(await as("lead-9", "team_lead", "acme"));
    expect(res.status).toBe(404);
  });

  it("un refus sans motif est refusé (400)", async () => {
    const res = await request(app).post(`/approvals/${id}/reject`).set(await as("lead-1", "team_lead")).send({});

    expect(res.status).toBe(400);
    expect(approvals.saved[0]?.status).toBe("pending");
  });

  it("sans jeton : 401", async () => {
    const res = await request(app).post(`/approvals/${id}/approve`);
    expect(res.status).toBe(401);
  });
});