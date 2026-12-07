import { describe, expect, it } from "vitest";
import { getCustomerAccountTool } from "../../src/agent/tools/get-customer-account.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import type { CrmClient, CustomerAccount } from "../../src/clients/crm-client.js";

const account = { id: "CUS-0042", plan: "business" } as CustomerAccount;

// Un faux CRM qui note avec quels arguments on l'a appelé.
function stubCrm() {
  const calls: [string, string][] = [];
  const crm: CrmClient = {
    getAccount: async (tenantId, customerId) => {
      calls.push([tenantId, customerId]);
      return customerId === "CUS-0042" ? account : null;
    },
  };
  return { crm, calls };
}

const signal = new AbortController().signal;
const base: ToolContext = { tenantId: "factura", userId: "u1", role: "agent" };

describe("getCustomerAccount", () => {
  it("lit le client du CONTEXTE, et ignore un customerId glissé par le modèle", async () => {
    const { crm, calls } = stubCrm();
    const tool = getCustomerAccountTool(crm);

    const args = tool.args.parse({ customerId: "CUS-0007" }); // zod retire le champ inconnu
    const result = await tool.execute(args, { ...base, customerId: "CUS-0042" }, signal);

    expect(result).toBe(account);
    expect(calls).toEqual([["factura", "CUS-0042"]]);
  });

  it("échoue proprement sans client sur le ticket", async () => {
    const tool = getCustomerAccountTool(stubCrm().crm);

    await expect(tool.execute({}, base, signal)).rejects.toMatchObject({ code: "no_customer_on_ticket" });
  });
});