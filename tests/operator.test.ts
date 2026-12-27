import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { knowledgeFilterFor } from "../src/policies/knowledge-access.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { TenantOverviewService } from "../src/services/tenant-overview-service.js";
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
    tenantOverviewService: new TenantOverviewService({
      currentMonthByTenant: async () => [
        { tenantId: "factura", name: "Factura", spentUsd: 60, budgetUsd: 50 },
        { tenantId: "nouveau", name: "Nouveau", spentUsd: 0, budgetUsd: null },
      ],
    }),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
}

async function getTenants(role: Role, tenantId: string) {
  const token = await signDevToken(SECRET, { userId: `${role}-1`, tenantId, role });
  return request(buildApp()).get("/operator/tenants").set("Authorization", `Bearer ${token}`);
}

describe("GET /operator/tenants (8.3b)", () => {
  it("l'opérateur voit tous les clients ; sans budget enregistré, la limite par défaut s'applique", async () => {
    const res = await getTenants("operator", "deskmind");
    expect(res.status).toBe(200);
    expect(res.body.tenants).toEqual([
      { tenantId: "factura", name: "Factura", spentUsd: 60, budgetUsd: 50, limitUsd: 150 },
      { tenantId: "nouveau", name: "Nouveau", spentUsd: 0, budgetUsd: 20, limitUsd: 60 },
    ]);
  });

  it("personne chez un client n'y a accès, pas même son admin", async () => {
    for (const role of ["agent", "team_lead", "head_of_support", "admin"] as const) {
      const res = await getTenants(role, "factura");
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Réservé à l'équipe DeskMind" });
    }
  });

  it("l'opérateur ne lit aucun document, même en les demandant tous", () => {
    expect(knowledgeFilterFor({ userId: "o", tenantId: "deskmind", role: "operator" }, "all").audiences).toEqual([]);
  });
});