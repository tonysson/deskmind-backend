import { pino } from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import type { Logger } from "../src/observability/logger.js";
import type { MonthlySpending } from "../src/repositories/ai-budget-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AiBudgetService } from "../src/services/ai-budget-service.js";
import { AskService } from "../src/services/ask-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { StubRetriever } from "./helpers/ask.js";

const SECRET = "un-secret-de-test-assez-long-pour-hs256";

function setup(currentMonth: () => Promise<MonthlySpending>) {
  const sent = new Set<string>();
  const error = vi.fn();
  const claimAlert = async (tenantId: string, level: string) => {
    const key = `${tenantId}:${level}`;
    return !sent.has(key) && Boolean(sent.add(key));
  };
  const budget = new AiBudgetService({ currentMonth, claimAlert }, { error } as unknown as Logger);
  const alerts = () => error.mock.calls.map(([line]) => (line as { alert?: string; event: string }).alert ?? (line as { event: string }).event);
  return { budget, alerts };
}
const spent = (spentUsd: number, budgetUsd: number | null = 50) => async () => ({ spentUsd, budgetUsd });

describe("AiBudgetService (7.5b)", () => {
  it.each([
    { cas: "sous le budget", dollars: 49.99, passe: true, alertes: [] },
    { cas: "budget atteint : on continue, on prévient", dollars: 50, passe: true, alertes: ["reached"] },
    { cas: "juste sous le plafond", dollars: 149.99, passe: true, alertes: ["reached"] },
    { cas: "plafond atteint (3 ×) : on arrête", dollars: 150, passe: false, alertes: ["blocked"] },
  ])("$cas", async ({ dollars, passe, alertes }) => {
    const { budget, alerts } = setup(spent(dollars));
    expect(await budget.allows("factura")).toBe(passe);
    expect(await budget.allows("factura")).toBe(passe); // la 2e demande n'envoie pas une 2e alerte
    expect(alerts()).toEqual(alertes);
  });

  it("un client sans budget enregistré a quand même une limite (20 $, donc 60 $ de plafond)", async () => {
    expect(await setup(spent(59, null)).budget.allows("nouveau")).toBe(true);
    expect(await setup(spent(60, null)).budget.allows("nouveau")).toBe(false);
  });

  it("base en panne : la demande passe, et l'erreur est dans les logs", async () => {
    const { budget, alerts } = setup(async () => Promise.reject(new Error("base éteinte")));
    expect(await budget.allows("factura")).toBe(true);
    expect(alerts()).toEqual(["budget.check_failed"]);
  });

  it("l'alerte garde la gravité « error » (50) de pino : sinon, une surveillance des erreurs ne la verrait pas", async () => {
    const lines: string[] = [];
    const logger = pino({}, { write: (line: string) => void lines.push(line) });
    await new AiBudgetService({ currentMonth: spent(50), claimAlert: async () => true }, logger).allows("factura");
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 50, event: "budget.alert", alert: "reached" });
  });
});

describe("les routes payantes (7.5b)", () => {
  it("plafond atteint : 402 avant tout appel à l'IA ; lire les tickets marche toujours, l'autre client aussi", async () => {
    const tickets = new TicketService(new InMemoryTicketRepository());
    const llm = new FakeLlmProvider();
    const app = createApp({
      approvalService: unusedApprovalService(),
      ticketService: tickets,
      ticketSummaryService: new TicketSummaryService(tickets, llm),
      ticketSummaryStreamService: new TicketSummaryStreamService(tickets, llm),
      askService: new AskService(new StubRetriever([]), llm, llm),
      agentService: unusedAgentService(), // lève une erreur si on l'appelle
      tokenVerifier: new JwtTokenVerifier(SECRET),
      logger: pino({ level: "silent" }),
      aiBudgetService: { allows: async (tenantId) => tenantId !== "factura" },
    });
    const as = async (tenantId: string) => ({ Authorization: `Bearer ${await signDevToken(SECRET, { tenantId, userId: "u1", role: "agent" })}` });
    const question = { question: "Délai de remboursement ?" };

    const refused = await request(app).post("/ask").set(await as("factura")).send(question);
    expect(refused.status).toBe(402);
    expect(refused.body.error).toMatch(/plafond/);
    expect((await request(app).post("/tickets/f1/assist").set(await as("factura"))).status).toBe(402);
    expect(llm.calls).toHaveLength(0);

    expect((await request(app).get("/tickets").set(await as("factura"))).status).toBe(200);
    expect((await request(app).post("/ask").set(await as("stocky")).send(question)).status).toBe(200);
  });
});

describe("createLlm (7.5b)", () => {
  it("un modèle sans prix empêche le démarrage", () => {
    const env = { LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "x" };
    expect(() => createLlm({ ...env, ANTHROPIC_MODEL: "claude-inconnu" }, new LlmUsageLog())).toThrow(/Aucun prix.*claude-inconnu/);
    expect(() => createLlm({ ...env, ANTHROPIC_MODEL: "claude-haiku-5-5" }, new LlmUsageLog())).not.toThrow();
  });
});