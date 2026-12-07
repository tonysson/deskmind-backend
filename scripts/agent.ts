// Usage : npm run agent -- "Bonjour, j'ai été prélevé deux fois de 106,80 € le 1er novembre." CUS-0042
// Le même cas qu'en 3.2, mais via AgentService : la boucle n'est plus dans le script.
import OpenAI from "openai";
import { pino } from "pino";
import { computeRefundTool } from "../src/agent/tools/compute-refund.js";
import { getCustomerAccountTool } from "../src/agent/tools/get-customer-account.js";
import { proposeRefundTool } from "../src/agent/tools/propose-refund.js";
import { getInvoicesTool } from "../src/agent/tools/get-invoices.js";
import { searchKnowledgeTool } from "../src/agent/tools/search-knowledge.js";
import { ToolRegistry } from "../src/agent/tools/tool-registry.js";
import { JsonFileBillingClient } from "../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../src/clients/crm-client.js";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { PgApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AgentService } from "../src/services/agent-service.js";

const message = process.argv[2];
const customerId = process.argv[3] ?? "CUS-0042";
const ticketId = process.argv[4] ?? "demo"; // la demande d'approbation est rattachée à ce ticket
if (!message) throw new Error('Donne un message : npm run agent -- "message du client" CUS-0042');

const logger = pino({ level: "info" });
const pool = createPool(databaseUrlFromEnv());
const usage = new LlmUsageLog();
const { llm } = createLlm(process.env, usage);
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const today = () => "2026-11-28"; // la date de référence des données du kit
const tools = new ToolRegistry(
  [
    getCustomerAccountTool(crm),
    getInvoicesTool(billing),
    searchKnowledgeTool(retriever),
    computeRefundTool(billing, crm, { today }),
    proposeRefundTool(billing, crm, new PgApprovalRequestRepository(pool), { today }),
  ],
  { logger },
);
const agent = new AgentService(llm, tools, { logger, today, tenantName: () => "Factura" });

try {
  const result = await agent.run({
    message,
    ctx: { tenantId: "factura", userId: "agent-demo", role: "agent", ticketId, customerId },
  });

  console.log("\nOutils appelés :");
  for (const c of result.toolCalls) {
    console.log(`  tour ${c.turn} · ${c.name}(${JSON.stringify(c.input)}) · ${c.durationMs} ms${c.isError ? ` · ERREUR ${c.output}` : ""}`);
    if ((c.name === "computeRefund" || c.name === "proposeRefund") && !c.isError) console.log(`      → ${c.output}`);
  }
  console.log(`\nArrêt : ${result.stopReason} après ${result.turns} tour(s)`);
  console.log(result.answer ? `\n${result.answer}\n` : "\n(pas de réponse : à transmettre à un humain)\n");
  const s = usage.summary();
  console.log(`${s.calls} appels au LLM · ${s.inputTokens} tokens en entrée · ${s.outputTokens} en sortie · ${s.costUsd.toFixed(5)} $`);
} finally {
  await pool.end();
}