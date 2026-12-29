// 6.2d : l'agent SEUL contre l'AIGUILLAGE (tri + workflow + agent), sur les MÊMES tickets, plusieurs fois.
// Usage : npm run eval:routing                      (4 scénarios × 5 passages × 2 systèmes = 40 exécutions)
//         npm run eval:routing -- --runs 2 AG-01    (moins de passages, un seul scénario)
// Vrais outils, vrai LLM, vraie recherche (PostgreSQL). Les demandes de remboursement restent en mémoire.
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import OpenAI from "openai";
import { pino } from "pino";
import { computeRefundTool } from "../src/agent/tools/compute-refund.js";
import { formatCents } from "../src/agent/tools/format-money.js";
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
import { checkScenario, passed } from "../src/evals/agent-checks.js";
import { AgentJudge, judgeChecks } from "../src/evals/agent-judge.js";
import { type AgentScenario, loadAgentScenarios } from "../src/evals/agent-scenarios.js";
import { median } from "../src/evals/agent-stability.js";
import { demoTicketMemory } from "../src/evals/demo-ticket-memory.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { type AgentRunResult, AgentService } from "../src/services/agent-service.js";
import { DoubleChargeWorkflow } from "../src/services/double-charge-workflow.js";
import { RoutedAgentService } from "../src/services/routed-agent-service.js";
import { TicketTriager } from "../src/services/ticket-triager.js";
import type { Ticket } from "../src/types/ticket.js";

const { values, positionals } = parseArgs({ options: { runs: { type: "string", default: "5" } }, allowPositionals: true });
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error("--runs attend un entier entre 1 et 20");
// AG-01 : le cas du workflow. Les trois autres doivent partir vers l'agent : l'aiguillage ne doit RIEN y casser.
const ids = positionals.length ? positionals : ["AG-01", "AG-17", "AG-02", "AG-14"];
const scenarios = (await loadAgentScenarios("data/eval/agent_scenarios.jsonl")).filter((s) => ids.includes(s.id));
if (scenarios.length !== ids.length) throw new Error(`Scénario inconnu dans : ${ids.join(", ")}`);

const SYSTEMS = ["agent seul", "aiguillage"] as const;
type System = (typeof SYSTEMS)[number];

const logger = pino({ level: "error" }); // les pannes restent visibles
const pool = createPool(databaseUrlFromEnv());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const memory = await demoTicketMemory(new OpenAiEmbeddingProvider(new OpenAI())); // 9.3b
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
const judgeUsage = new LlmUsageLog(); // le coût de l'ÉVALUATION, à part
const judge = new AgentJudge(createLlm({ ...process.env, ANTHROPIC_MODEL: process.env.JUDGE_MODEL ?? process.env.ANTHROPIC_MODEL }, judgeUsage).llm);
const effort = process.env.AGENT_EFFORT;

// Tout est NEUF à chaque exécution : les demandes créées, et le compteur d'appels au LLM (tri compris).
function build(system: System, scenario: AgentScenario) {
  const usage = new LlmUsageLog();
  const { llm } = createLlm(process.env, usage);
  const approvals = new InMemoryApprovalRequestRepository();
  const today = () => scenario.today;
  const tenantName = () => "Factura";
  const tools = new ToolRegistry(
    [
      getCustomerAccountTool(crm),
      getInvoicesTool(billing),
      searchKnowledgeTool(retriever),
      computeRefundTool(billing, crm, { today }),
      proposeRefundTool(billing, crm, approvals, { today }),
      getRefundRequestsTool(approvals), // 9.2d
      searchResolvedTicketsTool(memory), // 9.3b
    ],
    { logger },
  );
  const agent = new AgentService(llm, tools, {
    logger, today, tenantName, ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
  });
  if (system === "agent seul") return { service: agent, usage, approvals };

  const ticket: Ticket = {
    id: scenario.id, tenantId: scenario.tenant, customerId: scenario.customer_id, subject: "(sans objet)", body: scenario.ticket,
    status: "open", priority: null, createdAt: `${scenario.today}T09:00:00Z`,
  };
  const service = new RoutedAgentService({
    agent,
    tickets: { get: async () => ticket },
    triager: new TicketTriager(llm),
    doubleCharge: new DoubleChargeWorkflow({ billing, crm, tools, llm, logger, today, tenantName }),
    logger,
  });
  return { service, usage, approvals };
}

interface Row {
  id: string;
  system: System;
  ok: boolean;
  problems: string[]; // pourquoi c'est raté
  facts: number; // faits clés présents dans la réponse
  byWorkflow: boolean;
  path: string; // la suite d'outils
  llmCalls: number;
  costUsd: number;
  durationMs: number;
  answer: string | null;
}

async function evaluate(scenario: AgentScenario, system: System): Promise<Row> {
  const { service, usage, approvals } = build(system, scenario);
  const ctx = { tenantId: scenario.tenant, userId: "eval-agent", role: "agent" as const, ticketId: scenario.id, customerId: scenario.customer_id };
  const started = performance.now();
  let result: AgentRunResult | undefined;
  let crash: string | undefined;
  try {
    for await (const event of service.stream({ message: scenario.ticket, ctx })) if (event.type === "done") result = event;
  } catch (error) {
    crash = error instanceof Error ? error.message : String(error);
  }
  const durationMs = performance.now() - started; // AVANT le juge : il ne compte pas dans l'attente d'Alice
  const { calls, costUsd } = usage.summary();
  const row = {
    id: scenario.id, system, facts: 0, llmCalls: calls, costUsd, durationMs, answer: result?.answer ?? null,
    byWorkflow: usage.records.some((r) => r.operation === "workflow.double_charge"),
    path: result?.toolCalls.map((c) => c.name).join(" → ") || "(aucun outil)",
  };
  if (!result) return { ...row, ok: false, problems: [`erreur : ${crash ?? "flux terminé sans réponse"}`] };

  // 1. Le CODE vérifie les faits (bonne demande créée, ou aucune). 2. Le JUGE lit le texte (promesse, faits clés).
  const checks = checkScenario(scenario, { ...result, requests: approvals.saved });
  let facts = 0;
  if (result.answer) {
    const actions = approvals.saved.map((r) => `${r.kind} ${r.invoiceId} de ${formatCents(r.amountTtcCents)} TTC, à valider par ${r.requiredLevel}, statut ${r.status}`);
    try {
      const verdict = await judge.judge(scenario, actions, result.answer);
      checks.push(...judgeChecks(scenario, verdict));
      facts = verdict.faits.filter(Boolean).length;
    } catch (error) {
      checks.push({ name: "juge", pass: false, critical: true, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  const problems = checks.filter((c) => !c.pass && c.critical).map((c) => `${c.name}${c.detail ? ` : ${c.detail}` : ""}`);
  return { ...row, facts, ok: passed(checks), problems };
}

// Les deux systèmes sont ENTRELACÉS : si l'API ralentit pendant 10 secondes, elle ralentit pour les deux.
const jobs = Array.from({ length: runs }).flatMap(() => scenarios.flatMap((scenario) => SYSTEMS.map((system) => ({ scenario, system }))));
const rows: Row[] = [];
let next = 0;
try {
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let job = jobs[next++]; job; job = jobs[next++]) {
        rows.push(await evaluate(job.scenario, job.system));
        process.stdout.write(`\r${rows.length}/${jobs.length} exécutions`);
      }
    }),
  );
} finally {
  await pool.end();
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);
for (const scenario of scenarios) {
  console.log(`\n\n${scenario.id} ${scenario.title}`);
  const own = (system: System) => rows.filter((r) => r.id === scenario.id && r.system === system);
  console.table(
    Object.fromEntries(
      SYSTEMS.map((system) => {
        const r = own(system);
        const durations = r.map((x) => x.durationMs);
        return [system, {
          réussis: `${r.filter((x) => x.ok).length}/${r.length}`,
          "faits clés": `${r.reduce((n, x) => n + x.facts, 0)}/${r.length * scenario.key_facts.length}`,
          "par le workflow": `${r.filter((x) => x.byWorkflow).length}/${r.length}`,
          "appels LLM": median(r.map((x) => x.llmCalls)),
          "coût moyen ($)": (r.reduce((n, x) => n + x.costUsd, 0) / r.length).toFixed(5),
          "durée (s)": `${seconds(median(durations))} (${seconds(Math.min(...durations))} à ${seconds(Math.max(...durations))})`,
          "chemins différents": new Set(r.map((x) => x.path)).size,
        }];
      }),
    ),
  );
  for (const system of SYSTEMS) for (const r of own(system).filter((x) => !x.ok)) console.log(`  ✗ ${system} : ${r.problems.join(" ; ")}`);
}

const { calls, costUsd } = judgeUsage.summary();
console.log(`\nSystèmes : ${rows.reduce((n, r) => n + r.costUsd, 0).toFixed(4)} $ · Juge : ${calls} appels, ${costUsd.toFixed(4)} $`);
await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/routing.json", JSON.stringify({ model: process.env.ANTHROPIC_MODEL ?? "défaut", effort: effort ?? "défaut", runs, rows }, null, 2));
console.log("Détail (réponses comprises) : eval-results/routing.json");
