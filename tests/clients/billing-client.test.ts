import { describe, expect, it } from "vitest";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";

describe("JsonFileBillingClient (données du kit)", () => {
  it("liste les factures d'un client, les plus récentes d'abord, montants en centimes", async () => {
    const billing = await JsonFileBillingClient.load("data/billing/invoices.json");

    const invoices = await billing.listInvoices("factura", "CUS-0042", { limit: 12 });

    expect(invoices.map((i) => i.id).slice(0, 2)).toEqual(["INV-2026-00097", "INV-2026-00096"]); // le double prélèvement
    expect(invoices[0]).toMatchObject({ amountTtcCents: 10680, status: "paid", paymentMethod: "card" });
    expect(JSON.stringify(invoices)).not.toContain("6932"); // pas les 4 derniers chiffres
  });

  it("filtre par statut et par date, et isole les tenants", async () => {
    const billing = await JsonFileBillingClient.load("data/billing/invoices.json");

    const failed = await billing.listInvoices("factura", "CUS-0001", { status: "failed", limit: 12 });
    expect(failed.map((i) => i.id)).toEqual(["INV-2026-00003"]);
    const recent = await billing.listInvoices("factura", "CUS-0001", { since: "2026-10-15", limit: 12 });
    expect(recent.every((i) => i.issuedAt >= "2026-10-15")).toBe(true);
    expect(await billing.listInvoices("stocky", "CUS-0042", { limit: 12 })).toEqual([]);
  });
});