import { describe, expect, it } from "vitest";
import { proposeRefundTool,approvalRule } from "../../src/agent/tools/propose-refund.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";
import { InMemoryApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";


async function setup() {
  const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
  const crm = await JsonFileCrmClient.load("data/crm/customers.json");
  const approvals = new InMemoryApprovalRequestRepository();
  return { approvals, tool: proposeRefundTool(billing, crm, approvals, { today: () => "2026-11-28" }) };
}
const ctx = (customerId: string, ticketId?: string): ToolContext => ({
  tenantId: "factura",
  userId: "agent-1",
  role: "agent",
  customerId,
  ...(ticketId ? { ticketId } : {}),
});
const signal = new AbortController().signal;

describe("proposeRefund", () => {
  it("AG-01 : crée une demande en attente, montant recalculé, niveau team lead, demandeur = l'utilisateur du jeton", async () => {
    const { tool, approvals } = await setup();

    const out = await tool.execute({ invoiceId: "INV-2026-00097", reason: "double_charge" }, ctx("CUS-0042", "f1"), signal);

    expect(out).toMatchObject({ created: true, status: "pending", amountTtc: "106,80 €", approver: "un team lead" });
        // le POURQUOI part avec le résultat : le seuil franchi, chiffré
    expect(out).toMatchObject({ approvalRule: expect.stringMatching(/^106,80 € TTC est entre 100,00 € et 500,00 € : validation par un team lead/) });
    expect(approvals.saved[0]).toMatchObject({
      tenantId: "factura",
      ticketId: "f1",
      customerId: "CUS-0042",
      amountTtcCents: 10680,
      requiredLevel: "team_lead",
      requestedBy: "agent-1",
      rule: "CGV 7.3",
    });
  });

  it("AG-03 (411,84 €) : team lead aussi ; idempotent si on relance", async () => {
    const { tool, approvals } = await setup();
    const args = { invoiceId: "INV-2026-00045", reason: "annual_prorata" as const };

    await tool.execute(args, ctx("CUS-0023", "f3"), signal);
    const again = await tool.execute(args, ctx("CUS-0023", "f3"), signal);

    expect(again).toMatchObject({ created: false, amountTtc: "411,84 €" });
    expect(approvals.saved).toHaveLength(1);
  });

  it("refuse une facture non remboursable, sans rien enregistrer (AG-04, CGV 7.2)", async () => {
    const { tool, approvals } = await setup();

    await expect(
      tool.execute({ invoiceId: "INV-2026-00020", reason: "annual_prorata" }, ctx("CUS-0012", "f4"), signal),
    ).rejects.toMatchObject({ code: "not_refundable" });
    expect(approvals.saved).toEqual([]);
  });

  it("sans ticket, pas de demande", async () => {
    const { tool } = await setup();

    await expect(tool.execute({ invoiceId: "INV-2026-00097", reason: "double_charge" }, ctx("CUS-0042"), signal)).rejects.toMatchObject({
      code: "no_ticket",
    });
  });

  it("le modèle ne peut pas fixer le montant : un argument en trop est refusé par le schéma", async () => {
    const { tool } = await setup();

    expect(tool.args.safeParse({ invoiceId: "INV-2026-00097", reason: "double_charge", amountTtcCents: 999_999 }).success).toBe(false);
  });
    it("déjà approuvée : ne crée rien et prévient le modèle", async () => {
    const { tool, approvals } = await setup();
    const args = { invoiceId: "INV-2026-00097", reason: "double_charge" as const };
    await tool.execute(args, ctx("CUS-0042", "f1"), signal);
    await approvals.decide("factura", "req-1", { status: "approved", decidedBy: "lead-1" });

    const again = await tool.execute(args, ctx("CUS-0042", "f1"), signal);

    expect(again).toMatchObject({ created: false, status: "approved", instruction: expect.stringMatching(/déjà été approuvé/) });
    expect(approvals.saved).toHaveLength(1);
  });
});


describe("approvalRule", () => {
  it("dit le seuil franchi pour chaque niveau", () => {
    expect(approvalRule(2880, "agent")).toMatch(/^28,80 € TTC ≤ 100,00 € : l'agent support peut valider seul/);
    expect(approvalRule(60000, "head_of_support")).toMatch(/^600,00 € TTC > 500,00 € : validation par le head of support/);
  });
});