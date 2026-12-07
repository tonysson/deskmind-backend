import { describe, expect, it } from "vitest";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";

describe("JsonFileCrmClient (données du kit)", () => {
  it("lit un compte et le traduit en type DeskMind compact", async () => {
    const crm = await JsonFileCrmClient.load("data/crm/customers.json");

    const account = await crm.getAccount("factura", "CUS-0042");

    expect(account).toMatchObject({ id: "CUS-0042", plan: "business", billingCycle: "monthly", seats: 14, status: "active" });
    expect(JSON.stringify(account)).not.toContain("@"); // pas d'e-mail du contact
  });

  it("ne trouve pas un client d'un autre tenant", async () => {
    const crm = await JsonFileCrmClient.load("data/crm/customers.json");

    expect(await crm.getAccount("stocky", "CUS-0042")).toBeNull();
    expect(await crm.getAccount("stocky", "STK-0001")).toMatchObject({ plan: "scale" });
  });
});