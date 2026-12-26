// 6.2b : essayer le workflow « double prélèvement », AVANT de le brancher dans l'application.
// Usage : npm run workflow:try
// Appelle le vrai LLM (LLM_PROVIDER=anthropic dans .env). Aucune base : les demandes restent en mémoire.
import { pino } from "pino";
import { proposeRefundTool } from "../src/agent/tools/propose-refund.js";
import { ToolRegistry } from "../src/agent/tools/tool-registry.js";
import { JsonFileBillingClient } from "../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../src/clients/crm-client.js";
import { seedTickets } from "../src/data/seed-tickets.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { DoubleChargeWorkflow } from "../src/services/double-charge-workflow.js";

const logger = pino({ level: "silent" });
const usage = new LlmUsageLog();
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
const today = () => "2026-11-28"; // la date de référence des données du kit
const tools = new ToolRegistry([proposeRefundTool(billing, crm, new InMemoryApprovalRequestRepository(), { today })], { logger });
const workflow = new DoubleChargeWorkflow({ billing, crm, tools, llm: createLlm(process.env, usage).llm, logger, today, tenantName: () => "Factura" });

// f1 : un vrai double prélèvement. f2 : un mauvais tarif, comme si le tri s'était trompé.
for (const id of ["f1", "f2"]) {
  const ticket = seedTickets.find((t) => t.id === id);
  if (!ticket) throw new Error(`Ticket ${id} introuvable`);
  const before = usage.summary().calls;
  const started = performance.now();
  const result = await workflow.run(ticket, {
    tenantId: ticket.tenantId, userId: "agent-demo", role: "agent", ticketId: ticket.id, ...(ticket.customerId ? { customerId: ticket.customerId } : {}),
  });
  console.log(`\n=== ${id} : « ${ticket.body} »`);
  console.log(result.status === "done" ? `Facture en double : ${result.invoiceId}\n\n${result.answer}` : `Pas pour moi (${result.reason}) : ce ticket ira à l'agent.`);
  console.log(`\n${usage.summary().calls - before} appel(s) au LLM · ${Math.round(performance.now() - started)} ms`);
}