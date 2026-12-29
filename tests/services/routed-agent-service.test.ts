import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { proposeRefundTool } from "../../src/agent/tools/propose-refund.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";
import { FakeLlmProvider, type FakeTurn } from "../../src/llm/fake-llm-provider.js";
import { InMemoryTicketRepository } from "../../src/repositories/ticket-repository.js";
import { type AgentEvent, AgentService } from "../../src/services/agent-service.js";
import { DoubleChargeWorkflow } from "../../src/services/double-charge-workflow.js";
import { RoutedAgentService } from "../../src/services/routed-agent-service.js";
import { TicketService } from "../../src/services/ticket-service.js";
import { TicketTriager } from "../../src/services/ticket-triager.js";
import { InMemoryApprovalRequestRepository } from "../helpers/approvals.js";

const DOUBLE_CHARGE = '{"category":"double_charge","remaining":[]}';

// Le vrai aiguillage, le vrai workflow et le vrai agent : seul le LLM est faux. Les réponses arrivent dans l'ordre des appels.
async function setup(turns: FakeTurn[], customerId = "CUS-0042") {
  const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
  const crm = await JsonFileCrmClient.load("data/crm/customers.json");
  const approvals = new InMemoryApprovalRequestRepository();
  const logger = pino({ level: "silent" });
  const today = () => "2026-11-28";
  const llm = new FakeLlmProvider(turns);
  const tools = new ToolRegistry([proposeRefundTool(billing, crm, approvals, { today })], { logger });
  const tickets = new TicketService(
    new InMemoryTicketRepository([
      { id: "f1", tenantId: "factura", customerId, subject: "Prélevé deux fois", body: "Remboursez-moi", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
    ]),
  );
  const service = new RoutedAgentService({
    agent: new AgentService(llm, tools, { logger, today }),
    tickets,
    triager: new TicketTriager(llm),
    doubleCharge: new DoubleChargeWorkflow({ billing, crm, tools, llm, logger, today, tenantName: () => "Factura" }),
    logger,
  });
  const input = { message: "Prélevé deux fois\n\nRemboursez-moi", ctx: { tenantId: "factura", userId: "agent-1", role: "agent" as const, ticketId: "f1", customerId } };
  return { service, input, approvals, llm };
}

async function collect(stream: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("RoutedAgentService", () => {
  it("double prélèvement seul : le workflow répond, avec les mêmes événements que l'agent", async () => {
    const { service, input, approvals, llm } = await setup([DOUBLE_CHARGE, "Réponse du workflow"]);

    const events = await collect(service.stream(input));

    expect(events.map((e) => e.type)).toEqual(["status", "tool_call", "tool_result", "done"]);
    expect(events[1]).toMatchObject({ name: "proposeRefund", input: { invoiceId: "INV-2026-00097" } });
    expect(events.at(-1)).toMatchObject({ stopReason: "answered", answer: "Réponse du workflow", turns: 1 });
    expect(approvals.saved).toHaveLength(1);
    expect(llm.calls.map((c) => c.operation)).toEqual(["ticket.triage", "workflow.double_charge"]);
  });

  it("il reste une autre demande : l'agent prend tout le ticket", async () => {
    const { service, input, approvals } = await setup(['{"category":"double_charge","remaining":["PDF en panne"]}', "Réponse de l'agent"]);

    expect((await collect(service.stream(input))).at(-1)).toMatchObject({ type: "done", answer: "Réponse de l'agent" });
    expect(approvals.saved).toEqual([]);
  });

  it("9.2c : avec des captures, l'agent répond directement, sans tri", async () => {
    const { service, input, llm } = await setup(["Réponse de l'agent"]);

    expect((await collect(service.stream({ ...input, hasCaptures: true }))).at(-1)).toMatchObject({ type: "done", answer: "Réponse de l'agent" });
    expect(llm.calls.map((c) => c.operation)).toEqual(["agent.turn"]);
  });

  it("le tri s'est trompé : le workflow se retire, l'agent répond", async () => {
    const { service, input, approvals } = await setup([DOUBLE_CHARGE, "Réponse de l'agent"], "CUS-0017"); // aucun doublon

    expect((await collect(service.stream(input))).at(-1)).toMatchObject({ type: "done", answer: "Réponse de l'agent" });
    expect(approvals.saved).toEqual([]);
  });

  it("le tri est en panne : l'agent répond, comme avant", async () => {
    const { service, input } = await setup(["pas du JSON", "Réponse de l'agent"]);

    expect((await collect(service.stream(input))).at(-1)).toMatchObject({ type: "done", answer: "Réponse de l'agent" });
  });

  it("Stop pendant le tri : aucune demande n'est créée", async () => {
    const { service, input, approvals } = await setup([DOUBLE_CHARGE, "jamais écrit"]);

    await expect(collect(service.stream(input, AbortSignal.abort()))).rejects.toMatchObject({ kind: "aborted" });
    expect(approvals.saved).toEqual([]);
  });
});