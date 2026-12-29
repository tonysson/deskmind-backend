import { describe, expect, it } from "vitest";
import { getRefundRequestsTool } from "../../src/agent/tools/get-refund-requests.js";
import type { ToolContext } from "../../src/agent/tools/tool.js";
import type { NewApprovalRequest } from "../../src/types/approval.js";
import { InMemoryApprovalRequestRepository } from "../helpers/approvals.js";

const request: NewApprovalRequest = {
  tenantId: "factura", ticketId: "f1", customerId: "CUS-0042", kind: "refund", invoiceId: "INV-2026-00097", reason: "double_charge",
  amountHtCents: 8900, vatCents: 1780, amountTtcCents: 10680, rule: "CGV 7.3", explanation: "Doublon", requiredLevel: "team_lead", requestedBy: "agent-1",
};
const ctx = (customerId?: string): ToolContext => ({ tenantId: "factura", userId: "agent-1", role: "agent", ticketId: "f2", ...(customerId ? { customerId } : {}) });
const signal = new AbortController().signal;

describe("getRefundRequests (9.2d)", () => {
  it("rend les demandes du client du ticket, avec un statut expliqué, et jamais celles d'un autre", async () => {
    const approvals = new InMemoryApprovalRequestRepository();
    await approvals.create(request);
    const tool = getRefundRequestsTool(approvals);

    expect(await tool.execute({}, ctx("CUS-0042"), signal)).toMatchObject({
      count: 1,
      requests: [{ invoiceId: "INV-2026-00097", amountTtc: "106,80 €", status: "pending", meaning: expect.stringContaining("rien n'est encore accordé") }],
    });
    expect(await tool.execute({}, ctx("CUS-0012"), signal)).toEqual({ count: 0, requests: [] });
    await expect(tool.execute({}, ctx(), signal)).rejects.toThrow("no_customer_on_ticket");
  });
});