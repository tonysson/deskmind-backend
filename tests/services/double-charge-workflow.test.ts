import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { proposeRefundTool } from "../../src/agent/tools/propose-refund.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import type { BillingClient, Invoice } from "../../src/clients/billing-client.js";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";
import { FakeLlmProvider, type FakeTurn } from "../../src/llm/fake-llm-provider.js";
import { DoubleChargeWorkflow } from "../../src/services/double-charge-workflow.js";
import type { Ticket } from "../../src/types/ticket.js";
import { InMemoryApprovalRequestRepository } from "../helpers/approvals.js";

const ticket: Ticket = {
  id: "f1", tenantId: "factura", customerId: "CUS-0042", subject: "Prélevé deux fois",
  body: "J'ai été prélevé deux fois.", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z",
};
const ctx = (customerId?: string): ToolContext => ({ tenantId: "factura", userId: "agent-1", role: "agent", ticketId: "f1", ...(customerId ? { customerId } : {}) });

async function setup(turns: FakeTurn[], wrap: (billing: BillingClient) => BillingClient = (b) => b) {
  const billing = wrap(await JsonFileBillingClient.load("data/billing/invoices.json"));
  const crm = await JsonFileCrmClient.load("data/crm/customers.json");
  const approvals = new InMemoryApprovalRequestRepository();
  const logger = pino({ level: "silent" });
  const today = () => "2026-11-28";
  const llm = new FakeLlmProvider(turns);
  const tools = new ToolRegistry([proposeRefundTool(billing, crm, approvals, { today })], { logger });
  return { approvals, llm, workflow: new DoubleChargeWorkflow({ billing, crm, tools, llm, logger, today, tenantName: () => "Factura" }) };
}

describe("DoubleChargeWorkflow", () => {
  it("trouve la facture en double, crée la demande, et n'appelle le LLM qu'une fois, sans outil", async () => {
    const { workflow, approvals, llm } = await setup(["Analyse : … Brouillon pour le client : …"]);

    await expect(workflow.run(ticket, ctx("CUS-0042"))).resolves.toMatchObject({ status: "done", invoiceId: "INV-2026-00097" });

    expect(approvals.saved).toHaveLength(1);
    expect(approvals.saved[0]).toMatchObject({ invoiceId: "INV-2026-00097", amountTtcCents: 10680, status: "pending", requestedBy: "agent-1" });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.tools).toBeUndefined();
    expect(JSON.stringify(llm.calls[0]?.messages)).toContain("106,80 €");
  });

  it("sans doublon ou sans client, se retire : aucune demande, aucun appel au LLM", async () => {
    const { workflow, approvals, llm } = await setup([]);

    await expect(workflow.run(ticket, ctx("CUS-0017"))).resolves.toEqual({ status: "not_applicable", reason: "no_duplicate" });
    await expect(workflow.run(ticket, ctx())).resolves.toEqual({ status: "not_applicable", reason: "no_customer" });

    expect(approvals.saved).toEqual([]);
    expect(llm.calls).toEqual([]);
  });

  it("trois factures identiques : se retire, sans choisir à la place d'un humain", async () => {
    const { workflow, approvals } = await setup([], (billing) => ({
      getInvoice: (...args) => billing.getInvoice(...args),
      async listInvoices(...args) {
        const invoices = await billing.listInvoices(...args);
        const copy = invoices.find((i) => i.id === "INV-2026-00097") as Invoice;
        return [{ ...copy, id: "INV-2026-99999" }, ...invoices];
      },
    }));

    await expect(workflow.run(ticket, ctx("CUS-0042"))).resolves.toEqual({ status: "not_applicable", reason: "several_duplicates" });
    expect(approvals.saved).toEqual([]);
  });

  it("rédaction en échec, puis relance : toujours une seule demande", async () => {
    const { workflow, approvals } = await setup([{ text: "coupé", stopReason: "max_tokens" }, "Analyse : …"]);

    await expect(workflow.run(ticket, ctx("CUS-0042"))).rejects.toMatchObject({ kind: "invalid_output" });
    await expect(workflow.run(ticket, ctx("CUS-0042"))).resolves.toMatchObject({ status: "done" });

    expect(approvals.saved).toHaveLength(1);
  });

  it("la rédaction passe par le contrôle de sortie", async () => {
    const { workflow } = await setup(["Voir https://pirate.example/x"]);

    await expect(workflow.run(ticket, ctx("CUS-0042"))).resolves.toMatchObject({ answer: "Voir [lien retiré]" });
  });
});