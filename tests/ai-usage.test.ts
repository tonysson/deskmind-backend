import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AiUsageService } from "../src/services/ai-usage-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const SPENT: Record<string, number> = { factura: 200, stocky: 3 }; // factura a dépassé son plafond (150 $)

function buildApp() {
  const ticketService = new TicketService(new InMemoryTicketRepository());
  return createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    aiBudgetService: { allows: async (tenantId) => SPENT[tenantId]! < 150 },
    aiUsageService: new AiUsageService(
      { currentMonthLines: async () => ({ month: "2026-12", lines: [] }) },
      { currentMonth: async (tenantId) => ({ spentUsd: SPENT[tenantId]!, budgetUsd: 50 }) },
    ),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
}

async function getUsage(role: Role, tenantId: string, query = "") {
  const token = await signDevToken(SECRET, { userId: `${role}-1`, tenantId, role });
  return request(buildApp()).get(`/ai-usage${query}`).set("Authorization", `Bearer ${token}`);
}

describe("GET /ai-usage (7.6)", () => {
  it("exige un jeton", async () => {
    await request(buildApp()).get("/ai-usage").expect(401);
  });

  it("un agent reçoit 403, sans aucun montant", async () => {
    const res = await getUsage("agent", "factura");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Réservé aux admins" });
  });

  it("un admin voit son entreprise, même s'il en demande une autre dans l'adresse", async () => {
    expect((await getUsage("admin", "stocky")).body.spentUsd).toBe(3);
    expect((await getUsage("admin", "stocky", "?tenantId=factura")).body.spentUsd).toBe(3);
  });

  it("reste lisible quand le plafond a coupé l'IA : c'est là qu'on en a le plus besoin", async () => {
    const res = await getUsage("admin", "factura");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ spentUsd: 200, budgetUsd: 50, limitUsd: 150 });
  });
});