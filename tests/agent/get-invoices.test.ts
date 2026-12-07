import { describe, expect, it } from "vitest";
import { getInvoicesTool } from "../../src/agent/tools/get-invoices.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import type { BillingClient, InvoiceFilter } from "../../src/clients/billing-client.js";

function stubBilling() {
  const calls: [string, string, InvoiceFilter][] = [];
  const billing: BillingClient = {
    listInvoices: async (tenantId, customerId, filter) => {
      calls.push([tenantId, customerId, filter]);
      return [];
    },
     getInvoice: async () => null,
  };
  return { billing, calls };
}

const ctx: ToolContext = { tenantId: "factura", userId: "u1", role: "agent", customerId: "CUS-0042" };
const signal = new AbortController().signal;

describe("getInvoices", () => {
  it("passe les filtres du modèle, mais le client du contexte", async () => {
    const { billing, calls } = stubBilling();
    const tool = getInvoicesTool(billing);

    const args = tool.args.parse({ status: "paid", customerId: "CUS-0007" });
    expect(await tool.execute(args, ctx, signal)).toEqual({ count: 0, invoices: [] });
    expect(calls).toEqual([["factura", "CUS-0042", { status: "paid", limit: 12 }]]); // limit par défaut : 12
  });

  it("refuse une limite trop grande ou une date mal formée", () => {
    const tool = getInvoicesTool(stubBilling().billing);

    expect(tool.args.safeParse({ limit: 1000 }).success).toBe(false);
    expect(tool.args.safeParse({ since: "novembre" }).success).toBe(false);
  });
});