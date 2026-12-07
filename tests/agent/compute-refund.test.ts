import { describe, expect, it } from "vitest";
import { computeRefundTool } from "../../src/agent/tools/compute-refund.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";

// Les montants attendus des scénarios du kit (agent_scenarios.jsonl), calculés sur les VRAIES données.
async function tool() {
  const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
  const crm = await JsonFileCrmClient.load("data/crm/customers.json");
  return computeRefundTool(billing, crm, { today: () => "2026-11-28" });
}
const ctx = (customerId: string): ToolContext => ({ tenantId: "factura", userId: "u1", role: "agent", customerId });
const signal = new AbortController().signal;

describe("computeRefund sur les données du kit", () => {
  it.each([
    ["AG-01 double prélèvement", "CUS-0042", "INV-2026-00097", "double_charge", 10680],
    ["AG-02 mauvais tarif après downgrade", "CUS-0017", "INV-2026-00029", "wrong_price", 2880],
    ["AG-03 annuel dans les 30 jours", "CUS-0023", "INV-2026-00045", "annual_prorata", 41184],
  ] as const)("%s : %s → %i centimes TTC", async (_name, customerId, invoiceId, reason, expected) => {
    const t = await tool();

       expect(await t.execute({ invoiceId, reason }, ctx(customerId), signal)).toMatchObject({ eligible: true, amountTtcCents: expected, amountTtc: expect.stringMatching(/ €$/) });
  });

  it.each([
    ["AG-04 annuel hors délai", "CUS-0012", "INV-2026-00020", "CGV 7.2"],
    ["AG-05 mensuel", "CUS-0031", "INV-2026-00069", "CGV 7.1"],
  ] as const)("%s : refusé (%s)", async (_name, customerId, invoiceId, rule) => {
    const t = await tool();

    expect(await t.execute({ invoiceId, reason: "annual_prorata" }, ctx(customerId), signal)).toMatchObject({ eligible: false, rule });
  });

  it("la facture d'un AUTRE client est introuvable", async () => {
    const t = await tool();

    await expect(t.execute({ invoiceId: "INV-2026-00097", reason: "double_charge" }, ctx("CUS-0040"), signal)).rejects.toMatchObject({
      code: "invoice_not_found",
    });
  });
});