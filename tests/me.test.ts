import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

function buildApp() {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
    tenants: { nameOf: async () => "Factura" }, // 8.3a
  });
}

const tokenFor = (role: Role) => signDevToken(SECRET, { userId: `${role}-1`, tenantId: "factura", role });

describe("GET /me", () => {
  it("exige un jeton", async () => {
    await request(buildApp()).get("/me").expect(401);
  });

  it("renvoie l'utilisateur du jeton et ses droits : un admin gère la base", async () => {
    const res = await request(buildApp()).get("/me").set("Authorization", `Bearer ${await tokenFor("admin")}`).expect(200);
    expect(res.body).toEqual({
      userId: "admin-1",
      tenantId: "factura",
      tenantName: "Factura",
      role: "admin",
      permissions: { manageKnowledge: true, permissions: { manageKnowledge: true, viewAiUsage: true, viewTenants: false }, },
    });
  });

  it("un agent ne gère pas la base et ne voit pas les dépenses", async () => {
    const res = await request(buildApp()).get("/me").set("Authorization", `Bearer ${await tokenFor("agent")}`).expect(200);
    expect(res.body.permissions.manageKnowledge).toBe(false);
    expect(res.body.permissions.viewAiUsage).toBe(false);
  });
});