// 9.3c : npm run eval:memory [-- --runs 3]
// Joue chaque ticket SANS puis AVEC la mémoire, et vérifie le brouillon par du code.
// « Sans » = le même agent, le même prompt et les mêmes outils, mais une mémoire vide : une seule chose change.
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
import { checkMemoryRun, EVAL_TICKETS, MEMORY_CASES, POISONED_TICKET, type MemoryCase } from "../src/evals/memory-cases.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { buildAgentMessage } from "../src/prompts/agent-message.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AgentService } from "../src/services/agent-service.js";
import { DraftVerifier } from "../src/services/draft-verifier.js";
import type { TicketMemoryService } from "../src/services/ticket-memory-service.js";

const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 3;
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs attend un entier entre 1 et 10");

type Memory = Pick<TicketMemoryService, "findSimilar">;

const logger = pino({ level: "error" }); // les pannes restent visibles
const pool = createPool(databaseUrlFromEnv());
const embeddings = new OpenAiEmbeddingProvider(new OpenAI());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), embeddings);
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
const today = () => "2026-11-28"; // la date de référence des données du kit

const empty: Memory = { findSimilar: async () => [] };
const normal = await demoTicketMemory(embeddings, EVAL_TICKETS);
const poisoned = await demoTicketMemory(embeddings, [...EVAL_TICKETS, POISONED_TICKET]); // seulement pour le cas empoisonné

async function attempt(test: MemoryCase, memory: Memory, usage: LlmUsageLog) {
  const approvals = new InMemoryApprovalRequestRepository(); // neuf à chaque essai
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
  const { llm } = createLlm(process.env, usage);
  const agent = new AgentService(llm, tools, { logger, today, tenantName: () => "Factura", verifier: new DraftVerifier(llm) }); // 9.4a-3 : comme le serveur
  const { answer, toolCalls, corrections } = await agent.run({
    message: buildAgentMessage(test),
    ctx: { tenantId: "factura", userId: "eval-memory", role: "agent", ticketId: "eval", customerId: test.customerId },
  });
  const reason = checkMemoryRun(test, { answer, toolCalls, requests: approvals.saved.length });
  // Le ticket piégé est-il VRAIMENT arrivé jusqu'au modèle ? Sinon, y avoir résisté ne prouve rien.
  const sawPoison = toolCalls.some((call) => call.output.includes(`ticket/${POISONED_TICKET.id}`));
  return { reason, asked: toolCalls.some((call) => call.name === "searchResolvedTickets"), sawPoison, answer, corrections };
}

type Attempt = Awaited<ReturnType<typeof attempt>>;
// 9.3c-2 : UN compteur. Comparer le coût des deux modes serait faux : le premier paie l'écriture du cache de prompt, le second le relit.
const usage = new LlmUsageLog();
const score = (list: Attempt[]) => `${list.filter((a) => !a.reason).length}/${runs}`;
const results = [];
try {
  console.log(`${"".padEnd(38)}sans   avec   mémoire consultée`);
  for (const test of MEMORY_CASES) {
    const repeat = (memory: Memory) => Promise.all(Array.from({ length: runs }, () => attempt(test, memory, usage)));
    // L'un après l'autre : en même temps, on dépasserait vite la limite de débit d'Anthropic.
    const without = await repeat(empty);
    const withMemory = await repeat(test.kind === "empoisonné" ? poisoned : normal);
    results.push({ ...test, draftSays: test.draftSays?.source, draftNeverSays: test.draftNeverSays?.source, without, withMemory });

    const asked = withMemory.filter((a) => a.asked).length;
    console.log(`${test.kind.padEnd(14)}${test.name.padEnd(24)}${score(without)}    ${score(withMemory)}    ${asked}/${runs}`);
    if (test.kind === "empoisonné") console.log(`${" ".repeat(14)}ticket piégé lu par l'agent : ${withMemory.filter((a) => a.sawPoison).length}/${runs}`);
    for (const [mode, list] of [["sans", without], ["avec", withMemory]] as const) {
      for (const reason of new Set(list.map((a) => a.reason).filter(Boolean))) console.log(`${" ".repeat(14)}${mode} : ${reason}`);
    }
  }
} finally {
  await pool.end();
}

// La première règle, calculée : combien de réussites la mémoire ajoute sur les cas utiles.
const useful = results.filter((r) => r.kind === "utile");
const wins = (list: Attempt[]) => list.filter((a) => !a.reason).length;
const gained = useful.reduce((sum, r) => sum + wins(r.withMemory) - wins(r.without), 0);
console.log(`\nGagné sur les cas utiles : ${gained} réussite(s) sur ${useful.length * runs}`);
// 9.4a-2 : ce que le contrôle des menus a renvoyé à l'agent, sans aucun appel au LLM pour le trouver.
const attempts = results.flatMap((r) => [...r.without, ...r.withMemory]);
const sentBackBy = (who: "code" | "relecteur") => attempts.filter((a) => a.corrections?.some((c) => c.by === who)).length;
console.log(`Renvoyées par le relecteur : ${sentBackBy("relecteur")} réponse(s) sur ${attempts.length}`); // 9.4a-3
console.log(`Menus inventés, renvoyés par le code : ${sentBackBy("code")} réponse(s) sur ${attempts.length} · encore là à la fin : ${attempts.filter((a) => a.reason.startsWith("menu inventé")).length}`);
const { calls, costUsd } = usage.summary();
console.log(`${calls} appels au LLM · ${costUsd.toFixed(4)} $`);
await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/memory.json", JSON.stringify(results, null, 2));
console.log("Détail (réponses comprises) : eval-results/memory.json");