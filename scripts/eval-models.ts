// 9.5a : npx tsx --env-file-if-exists=.env scripts/eval-models.ts [--runs 2]
// Le même agent, sur les mêmes tickets, avec deux modèles.
import { mkdir, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { pino } from "pino";
import { computeRefundTool } from "../src/agent/tools/compute-refund.js";
import { getCustomerAccountTool } from "../src/agent/tools/get-customer-account.js";
import { getInvoicesTool } from "../src/agent/tools/get-invoices.js";
import { getRefundRequestsTool } from "../src/agent/tools/get-refund-requests.js";
import { proposeRefundTool } from "../src/agent/tools/propose-refund.js";
import { searchKnowledgeTool } from "../src/agent/tools/search-knowledge.js";
import { searchResolvedTicketsTool } from "../src/agent/tools/search-resolved-tickets.js";
import { ToolRegistry } from "../src/agent/tools/tool-registry.js";
import { JsonFileBillingClient } from "../src/clients/billing-client.js";
import { JsonFileCrmClient } from "../src/clients/crm-client.js";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { demoTicketMemory } from "../src/evals/demo-ticket-memory.js";
import { checkMemoryRun, EVAL_TICKETS, type MemoryCase } from "../src/evals/memory-cases.js";
import { TEAM_CASES } from "../src/evals/team-cases.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { buildAgentMessage } from "../src/prompts/agent-message.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AgentService, DEFAULT_AGENT_LIMITS, type AgentRunResult } from "../src/services/agent-service.js";
import { DraftVerifier } from "../src/services/draft-verifier.js";

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-6";
// Seulement les tickets où Haiku se trompe parfois. Là où il réussit toujours, un modèle plus cher n'a rien à gagner.
const CASES = TEAM_CASES.filter((c) => ["deuxième compte", "pdf + relances", "relance + virement", "webhook + import", "numéro + e-mails"].includes(c.name));

const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 2;
if (!Number.isInteger(runs) || runs < 1 || runs > 5) throw new Error("--runs attend un entier entre 1 et 5");

const logger = pino({ level: "error" });
const pool = createPool(databaseUrlFromEnv());
const embeddings = new OpenAiEmbeddingProvider(new OpenAI());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), embeddings);
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
const memory = await demoTicketMemory(embeddings, EVAL_TICKETS);
const today = () => "2026-11-28"; // la date de référence des données du kit
const usage = { [HAIKU]: new LlmUsageLog(), [SONNET]: new LlmUsageLog() };
type Model = keyof typeof usage;
// Un modèle plus fort peut répondre moins vite : on lui laisse le temps.
const llmFor = (model: Model, log: LlmUsageLog) => createLlm({ ...process.env, ANTHROPIC_MODEL: model, LLM_TIMEOUT_MS: "90000" }, log).llm;

async function attempt(model: Model, test: MemoryCase) {
  const approvals = new InMemoryApprovalRequestRepository();
  const tools = new ToolRegistry(
    [
      getCustomerAccountTool(crm),
      getInvoicesTool(billing),
      searchKnowledgeTool(retriever),
      computeRefundTool(billing, crm, { today }),
      proposeRefundTool(billing, crm, approvals, { today }),
      getRefundRequestsTool(approvals),
      searchResolvedTicketsTool(memory),
    ],
    { logger },
  );
  const agent = new AgentService(llmFor(model, usage[model]), tools, {
    logger, today, tenantName: () => "Factura",
    // Le relecteur reste Haiku des deux côtés : on ne change QUE le modèle de l'agent.
    verifier: new DraftVerifier(llmFor(HAIKU, usage[model])),
    limits: { ...DEFAULT_AGENT_LIMITS, maxTokensPerTurn: 4000 }, // aucune réponse ne doit être coupée
  });
  const started = performance.now();
  let answer: string | null = null;
  let reason: string;
  try {
    const result: AgentRunResult = await agent.run({
      message: buildAgentMessage(test),
      ctx: { tenantId: "factura", userId: "eval-models", role: "agent", ticketId: "eval", customerId: test.customerId },
    });
    answer = result.answer;
    reason = checkMemoryRun(test, { ...result, requests: approvals.saved.length });
  } catch (err) {
    reason = `erreur : ${err instanceof Error ? err.message : String(err)}`;
  }
  return { reason, answer, seconds: (performance.now() - started) / 1000 };
}

type Attempt = Awaited<ReturnType<typeof attempt>>;
const wins = (list: Attempt[]) => list.filter((a) => !a.reason).length;
const results: { name: string; haiku: Attempt[]; sonnet: Attempt[] }[] = [];
try {
  console.log(`${"".padEnd(24)}Haiku   Sonnet`);
  for (const test of CASES) {
    const repeat = (model: Model) => Promise.all(Array.from({ length: runs }, () => attempt(model, test)));
    const [haiku, sonnet] = await Promise.all([repeat(HAIKU), repeat(SONNET)]);
    results.push({ name: test.name, haiku, sonnet });
    console.log(`${test.name.padEnd(24)}${wins(haiku)}/${runs}     ${wins(sonnet)}/${runs}`);
  }
} finally {
  await pool.end();
}

for (const [label, model, list] of [["Haiku", HAIKU, results.flatMap((r) => r.haiku)], ["Sonnet", SONNET, results.flatMap((r) => r.sonnet)]] as const) {
  const cost = usage[model].summary().costUsd;
  const seconds = list.reduce((sum, a) => sum + a.seconds, 0) / list.length;
  console.log(`\n${label.padEnd(8)}${wins(list)}/${list.length} réussites · ${(cost / list.length).toFixed(4)} $ par ticket · ${seconds.toFixed(1)} s · total ${cost.toFixed(4)} $`);
  for (const reason of new Set(list.map((a) => a.reason).filter(Boolean))) console.log(`        ${reason}`);
}
await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/models.json", JSON.stringify(results, null, 2));
console.log("\nDétail (réponses comprises) : eval-results/models.json");