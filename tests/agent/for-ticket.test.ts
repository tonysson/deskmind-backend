import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { forTicket } from "../../src/agent/tools/for-ticket.js";
import { getCustomerAccountTool } from "../../src/agent/tools/get-customer-account.js";
import { getInvoicesTool } from "../../src/agent/tools/get-invoices.js";
import { proposeRefundTool } from "../../src/agent/tools/propose-refund.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { JsonFileBillingClient } from "../../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../../src/clients/crm-client.js";
import { seedTickets } from "../../src/data/seed-tickets.js";
import { InMemoryApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";
import { InMemoryTicketRepository } from "../../src/repositories/ticket-repository.js";
import { TicketService } from "../../src/services/ticket-service.js";

// Le contexte d'un appel MCP : une identité, mais ni ticket ni client.
const ctx = { tenantId: "factura", userId: "alice", role: "agent" as const };

function setup() {
  const listInvoices = vi.fn().mockResolvedValue([]);
  const getAccount = vi.fn().mockResolvedValue({ plan: "Pro" });
  const tickets = new TicketService(
    new InMemoryTicketRepository([...seedTickets, { ...seedTickets[0]!, id: "sans-client", tenantId: "factura" }]),
  );
  const registry = new ToolRegistry([forTicket(getInvoicesTool({ listInvoices, getInvoice: vi.fn() }), tickets), forTicket(getCustomerAccountTool({ getAccount }), tickets)], {
    logger: pino({ level: "silent" }),
  });
  const run = (name: string, input: unknown) => registry.run({ id: "1", name, input }, ctx);
  return { registry, run, listInvoices, getAccount };
}

describe("forTicket + proposeRefund (6.1d)", () => {
  async function setupRefund() {
    const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
    const crm = await JsonFileCrmClient.load("data/crm/customers.json");
    const approvals = new InMemoryApprovalRequestRepository();
    const tickets = new TicketService(new InMemoryTicketRepository(seedTickets));
    const registry = new ToolRegistry([forTicket(proposeRefundTool(billing, crm, approvals, { today: () => "2026-11-28" }), tickets)], {
      logger: pino({ level: "silent" }),
    });
    const propose = (input: object) => registry.run({ id: "1", name: "proposeRefund", input }, ctx);
    return { approvals, propose };
  }
  const input = { ticketId: "f1", invoiceId: "INV-2026-00097", reason: "double_charge" };

  it("crée une demande EN ATTENTE, au nom de l'utilisateur du jeton, une seule fois", async () => {
    const { approvals, propose } = await setupRefund();
    expect((await propose(input)).isError).toBe(false);
    await propose(input);
    expect(approvals.saved).toHaveLength(1);
    expect(approvals.saved[0]).toMatchObject({ status: "pending", requestedBy: "alice", ticketId: "f1", customerId: "CUS-0042", amountTtcCents: 10680 });
  });

  it("refuse un montant fourni par l'appelant", async () => {
    const { approvals, propose } = await setupRefund();
    expect((await propose({ ...input, amountTtcCents: 999_999 })).content).toContain("invalid_arguments");
    expect(approvals.saved).toHaveLength(0);
  });

  it("refuse la facture d'un autre client que celui du ticket", async () => {
    const { approvals, propose } = await setupRefund();
    expect((await propose({ ...input, ticketId: "f2" })).content).toContain("invoice_not_found");
    expect(approvals.saved).toHaveLength(0);
  });
});

describe("forTicket", () => {
  it("ajoute ticketId au schéma, sans jamais proposer customerId", () => {
    const [invoices, account] = setup().registry.definitions();
    expect(Object.keys(invoices!.inputSchema.properties as object).sort()).toEqual(["limit", "since", "status", "ticketId"]);
    expect(account!.inputSchema.required).toEqual(["ticketId"]);
  });

  it("retrouve le client du ticket et garde les filtres de l'outil", async () => {
    const { run, listInvoices } = setup();
    expect((await run("getInvoices", { ticketId: "f1", status: "paid" })).isError).toBe(false);
    expect(listInvoices).toHaveBeenCalledWith("factura", "CUS-0042", { limit: 12, status: "paid" });
  });

  it("ignore un customerId ajouté par l'appelant", async () => {
    const { run, getAccount } = setup();
    await run("getCustomerAccount", { ticketId: "f1", customerId: "CUS-0017" });
    expect(getAccount).toHaveBeenCalledWith("factura", "CUS-0042");
  });

  it.each(["t1", "nexiste-pas"])("ticket %s (autre tenant ou inexistant) : la même erreur, et aucune lecture", async (ticketId) => {
    const { run, listInvoices } = setup();
    expect(await run("getInvoices", { ticketId })).toEqual({ content: '{"error":"ticket_not_found"}', isError: true });
    expect(listInvoices).not.toHaveBeenCalled();
  });

  it("ticket sans client : l'erreur habituelle de l'outil", async () => {
    expect((await setup().run("getInvoices", { ticketId: "sans-client" })).content).toBe('{"error":"no_customer_on_ticket"}');
  });
});