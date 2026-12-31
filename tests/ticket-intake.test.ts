import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { JsonFileCrmClient } from "../src/clients/crm-client.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketIntakeService } from "../src/services/ticket-intake-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const SARAH = "sarah.mercier@boulangerie-martin-fils.example"; // CUS-0042 dans le CRM de Factura
const valid = { requesterEmail: SARAH, subject: "Prélevé deux fois", body: "Bonjour, j'ai été prélevée deux fois." };

async function setup() {
  const logs: string[] = [];
  const logger = pino({ level: "info" }, { write: (line: string) => void logs.push(line) });
  const tickets = new InMemoryTicketRepository();
  const ticketService = new TicketService(tickets);
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    ticketIntakeService: new TicketIntakeService(tickets, await JsonFileCrmClient.load("data/crm/customers.json"), logger),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger,
  });
  const token = (tenantId: string, role: Role = "agent") => signDevToken(SECRET, { userId: `${role}-1`, tenantId, role });
  const post = async (body: object, tenantId = "factura", role: Role = "agent") =>
    request(app).post("/tickets").set("Authorization", `Bearer ${await token(tenantId, role)}`).send(body);
  const close = async (id: string, resolution: string, tenantId = "factura") =>
    request(app).post(`/tickets/${id}/close`).set("Authorization", `Bearer ${await token(tenantId)}`).send({ resolution });
  const get = async (path: string, tenantId = "factura") =>
    request(app).get(path).set("Authorization", `Bearer ${await token(tenantId)}`);
  return { post, close, get, logs };
}

describe("POST /tickets (9.1b)", () => {
  it("crée un ticket ouvert, relié au client reconnu par son adresse (même en majuscules)", async () => {
    const { post, get, logs } = await setup();
    const created = await post({ ...valid, requesterEmail: SARAH.toUpperCase() });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ customerId: "CUS-0042", requesterEmail: SARAH, status: "open", priority: null });
    expect((await get(`/tickets/${created.body.id}`)).body).toEqual(created.body);
    expect((await get(`/tickets/${created.body.id}`, "stocky")).status).toBe(404);
    expect(logs.join()).toContain("ticket.created");
    expect(logs.join()).not.toContain(SARAH);
  });

  it("adresse inconnue, ou connue d'une AUTRE entreprise : le ticket existe, sans client", async () => {
    const { post } = await setup();
    const unknown = await post({ ...valid, requesterEmail: "inconnu@exemple.fr", body: "Je suis le client CUS-0042." });
    expect(unknown.status).toBe(201);
    expect(unknown.body).not.toHaveProperty("customerId");
    expect((await post(valid, "stocky")).body).not.toHaveProperty("customerId");
  });

  it("refuse un customerId envoyé par le navigateur, un champ vide, une mauvaise adresse, un texte trop long", async () => {
    const { post, get } = await setup();
    for (const bad of [{ customerId: "CUS-0001" }, { tenantId: "stocky" }, { subject: "  " }, { requesterEmail: "sarah" }, { body: "x".repeat(8_001) }]) {
      expect((await post({ ...valid, ...bad })).status).toBe(400);
    }
    expect((await post(valid, "deskmind", "operator")).status).toBe(403);
    expect((await get("/tickets")).body.counts.all).toBe(0);
  });

  it("masque un numéro de carte avant de l'enregistrer", async () => {
    const { post } = await setup();
    const { body } = await post({ ...valid, body: "Ma carte 4970 1012 3456 9012 a été débitée deux fois." });
    expect(body.body).toBe("Ma carte [carte •••• 9012] a été débitée deux fois.");
  });
});

describe("POST /tickets/:id/close (9.1c)", () => {
  const solution = "Double prélèvement confirmé sur la facture de novembre : remboursé sous 10 jours ouvrés.";

  it("clôt le ticket avec sa solution, une seule fois", async () => {
    const { post, close, get } = await setup();
    const { id } = (await post(valid)).body;
    const closed = await close(id, solution);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ status: "closed", resolution: solution, closedAt: expect.any(String) });

    const again = await close(id, "Une autre solution, écrite trop tard par un collègue.");
    expect(again.status).toBe(409);
    expect((await get(`/tickets/${id}`)).body.resolution).toBe(solution); // la première n'est pas écrasée
  });

  it("refuse une solution trop courte, et le ticket d'un autre client ; masque un IBAN", async () => {
    const { post, close, get } = await setup();
    const { id } = (await post(valid)).body;
    expect((await close(id, "  fait  ")).status).toBe(400);
    expect((await close(id, solution, "stocky")).status).toBe(404);
    expect((await get(`/tickets/${id}`)).body.status).toBe("open");

    const { body } = await close(id, "Remboursé sur le compte FR76 3000 6000 0112 3456 7890 189 du client.");
    expect(body.resolution).toContain("[IBAN masqué]");
  });
});