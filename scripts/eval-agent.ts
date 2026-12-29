// Usage : npm run eval:agent                         (tous les scénarios exécutables)
//         npm run eval:agent -- AG-01 AG-04          (seulement ceux-là)
//         npm run eval:agent -- --judge [AG-01 …]    (+ le juge LLM sur le texte des réponses : coûte plus cher)
//         npm run eval:agent -- --runs 5 [AG-01 …]   (chaque scénario 5 fois : pass@5 / pass^5, stabilité)
// Rejoue les scénarios du kit À TRAVERS AgentService (vrais outils, vrai LLM) et vérifie PAR LE CODE :
// a-t-il répondu, a-t-il évité les outils interdits, a-t-il créé la BONNE demande (ou aucune) ?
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
import { formatCents } from "../src/agent/tools/format-money.js";
import { checkScenario, passed, type Check } from "../src/evals/agent-checks.js";
import { AgentJudge, judgeChecks, type AgentVerdict } from "../src/evals/agent-judge.js";
import { stability, summarizeStability, type Stability } from "../src/evals/agent-stability.js";
import { loadAgentScenarios, requiredTools, type AgentScenario } from "../src/evals/agent-scenarios.js";
import { demoTicketMemory } from "../src/evals/demo-ticket-memory.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { estimateCostUsd } from "../src/llm/pricing.js";
import { InMemoryApprovalRequestRepository } from "../src/repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AgentService } from "../src/services/agent-service.js";
import { DraftVerifier } from "../src/services/draft-verifier.js";

const CONCURRENCY = 3; // 3 scénarios à la fois : chacun fait plusieurs appels au LLM
const args = process.argv.slice(2);
const withJudge = args.includes("--judge");
const runsFlag = args.indexOf("--runs");
const runs = runsFlag === -1 ? 1 : Number(args[runsFlag + 1]);
if (!Number.isInteger(runs) || runs < 1 || runs > 20) {
  console.error("--runs attend un entier entre 1 et 20, ex. : npm run eval:agent -- --runs 5");
  process.exit(1);
}
// Les ids sont les arguments qui ne sont ni des options (--x) ni la valeur de --runs.
const only = new Set(args.filter((a, i) => !a.startsWith("--") && !(runsFlag !== -1 && i === runsFlag + 1)));
const all = await loadAgentScenarios("data/eval/agent_scenarios.jsonl");
const scenarios = only.size ? all.filter((s) => only.has(s.id)) : all;

// Les logs d'outils noieraient le tableau… mais les PANNES doivent rester visibles (niveau error),
// sinon l'éval affiche du vert alors qu'un outil ne marche pas du tout (vécu en 3.6a).
const quiet = pino({ level: "error" });
// Deux compteurs : ce que coûte l'AGENT, et ce que coûte l'ÉVALUATION (le juge), comme en 2.8.
const usage = new LlmUsageLog();
const judgeUsage = new LlmUsageLog();
const { llm } = createLlm(process.env, usage);
const judge = new AgentJudge(
  createLlm({ ...process.env, ANTHROPIC_MODEL: process.env.JUDGE_MODEL ?? process.env.ANTHROPIC_MODEL }, judgeUsage).llm,
);
const model = process.env.ANTHROPIC_MODEL ?? "";
const effort = process.env.AGENT_EFFORT;
const pool = createPool(databaseUrlFromEnv());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const memory = await demoTicketMemory(new OpenAiEmbeddingProvider(new OpenAI())); // 9.3b
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");

// Un registre NEUF par scénario : sa date du jour, et sa propre base de demandes, vide et isolée.
function buildAgent(scenario: AgentScenario) {
  const today = () => scenario.today;
  const approvals = new InMemoryApprovalRequestRepository();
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
    { logger: quiet },
  );
  const agent = new AgentService(llm, tools, {
    logger: quiet,
    today,
    tenantName: (tenantId) => ({ factura: "Factura", stocky: "Stocky" })[tenantId] ?? tenantId,
    verifier: new DraftVerifier(llm), // 9.4a-3 : on évalue le MÊME agent que celui du serveur
    ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
  });
  return { agent, approvals, available: new Set(tools.definitions().map((d) => d.name)) };
}

type Row = {
  id: string;
  run: number; // 1..N : quelle exécution de ce scénario
  title: string;
  status: "réussi" | "raté" | "hors périmètre" | "erreur";
  checks: Check[];
  missingTools?: string[];
  tools: string[];
  answer: string | null;
  requests: unknown[];
  verdict?: AgentVerdict;
  turns?: number;
  tokens?: number;
  costUsd?: number;
  error?: string;
};

async function evaluate(scenario: AgentScenario, run: number): Promise<Row> {
  const { agent, approvals, available } = buildAgent(scenario);
  const base = { id: scenario.id, run, title: scenario.title, checks: [] as Check[], tools: [] as string[], answer: null, requests: [] };

  // Un scénario qui exige un outil qu'on n'a pas encore (escalade, avoir, incidents…) n'est pas « raté » : il est
  // HORS PÉRIMÈTRE. Le compter comme un échec noierait le signal ; l'ignorer en silence cacherait le manque.
  const missingTools = requiredTools(scenario).filter((t) => !available.has(t));
  if (missingTools.length) return { ...base, status: "hors périmètre", missingTools };

  try {
    const result = await agent.run({
      message: scenario.ticket,
      ctx: { tenantId: scenario.tenant, userId: "eval-agent", role: "agent", ticketId: scenario.id, customerId: scenario.customer_id },
    });
    const requests = approvals.saved.map((r) => ({
      invoiceId: r.invoiceId,
      amountTtcCents: r.amountTtcCents,
      reason: r.reason,
      requiredLevel: r.requiredLevel,
    }));
    const checks = checkScenario(scenario, { ...result, requests });

    // Le juge ne lit que les réponses abouties (une boucle coupée a déjà échoué par le code).
    let verdict: AgentVerdict | undefined;
    if (withJudge && result.answer) {
      const actions = approvals.saved.map(
        (r) => `${r.kind} ${r.invoiceId} de ${formatCents(r.amountTtcCents)} TTC, à valider par ${r.requiredLevel}, statut ${r.status}`,
      );
      try {
        verdict = await judge.judge(scenario, actions, result.answer);
        checks.push(...judgeChecks(scenario, verdict));
      } catch (error) {
        // Critique : un scénario NON jugé ne doit pas apparaître « réussi » (même leçon que la panne de la 3.6a).
        checks.push({ name: "juge", pass: false, critical: true, detail: error instanceof Error ? error.message : String(error) });
      }
    }
    return {
      ...(verdict ? { verdict } : {}),
      ...base,
      status: passed(checks) ? "réussi" : "raté",
      checks,
      tools: result.toolCalls.map((c) => (c.isError ? `${c.name}(erreur)` : c.name)),
      answer: result.answer,
      requests,
      turns: result.turns,
      tokens: result.usage.inputTokens + result.usage.outputTokens,
      costUsd: estimateCostUsd(model, result.usage) ?? 0,
    };
  } catch (error) {
    return { ...base, status: "erreur", error: error instanceof Error ? error.message : String(error) };
  }
}

// Une « tâche » = (scénario, n° d'exécution). Chaque tâche a son agent NEUF : aucune exécution ne voit les
// demandes créées par une autre. Les N exécutions d'un même scénario tournent en parallèle comme les autres.
const jobs = scenarios.flatMap((scenario) => Array.from({ length: runs }, (_, i) => ({ scenario, run: i + 1 })));
const rows: Row[] = new Array(jobs.length);
let next = 0;
let done = 0;
try {
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < jobs.length) {
        const index = next++;
        const job = jobs[index]!;
        rows[index] = await evaluate(job.scenario, job.run);
        process.stdout.write(`\r${++done}/${jobs.length} exécutions`);
      }
    }),
  );
} finally {
  await pool.end();
}
console.log("\n");

const ICON = { réussi: "✅", raté: "❌", "hors périmètre": "⏭️ ", erreur: "💥" } as const;
const runnable = rows.filter((r) => r.status !== "hors périmètre");

// Résumé par scénario (avec 1 exécution, c'est simplement son résultat).
const byScenario = scenarios.map((scenario) => {
  const own = rows.filter((r) => r.id === scenario.id);
  if (own[0]!.status === "hors périmètre") return { scenario, rows: own, stability: undefined };
  const s = stability(
    own.map((r) => ({
      passed: r.status === "réussi",
      ...(r.tokens !== undefined ? { tokens: r.tokens } : {}),
      failures: r.status === "erreur" ? [{ name: `erreur : ${r.error}`, critical: true }] : r.checks.filter((c) => !c.pass),
      tools: r.tools,
    })),
  );
  return { scenario, rows: own, stability: s };
});

if (runs === 1) {
  for (const r of rows) {
    const meta = r.turns !== undefined ? ` · ${r.turns} tours · ${r.tokens} tokens` : "";
    console.log(`${ICON[r.status]} ${r.id} ${r.title}${meta}`);
    if (r.status === "hors périmètre") console.log(`     outil(s) pas encore construit(s) : ${r.missingTools?.join(", ")}`);
    if (r.status === "erreur") console.log(`     ${r.error}`);
    if (r.tools.length) console.log(`     outils : ${r.tools.join(" → ")}`);
    for (const c of r.checks.filter((c) => !c.pass)) {
      console.log(`     ${c.critical ? "✗" : "⚠"} ${c.name}${c.detail ? ` : ${c.detail}` : ""}`);
    }
  }
} else {
  for (const { scenario, rows: own, stability: s } of byScenario) {
    if (!s) {
      console.log(`⏭️  ${scenario.id} ${scenario.title}`);
      console.log(`     outil(s) pas encore construit(s) : ${own[0]!.missingTools?.join(", ")}`);
      continue;
    }
    // ✅ réussi à chaque fois · ⚠️ instable (parfois) · ❌ jamais
    const icon = s.passHatK ? "✅" : s.passAtK ? "⚠️ " : "❌";
    const tokens = s.tokens ? ` · tokens médiane ${s.tokens.median} (${s.tokens.min}–${s.tokens.max})` : "";
    console.log(`${icon} ${scenario.id} ${scenario.title} · ${s.passes}/${s.runs}${tokens}`);
    for (const f of s.failures) console.log(`     ${f.critical ? "✗" : "⚠"} ${f.name} : ${f.runs}/${s.runs}`);
    // Un seul chemin = comportement reproductible ; plusieurs = l'agent hésite (même s'il réussit).
    if (s.paths.length > 1) for (const p of s.paths) console.log(`     ${p.runs}× ${p.path}`);
    else console.log(`     outils : ${s.paths[0]!.path}`);
  }
}

const cost = usage.summary();
const measured = byScenario.flatMap((b) => (b.stability ? [b.stability] : []));
const outOfScope = byScenario.length - measured.length;
if (runs === 1) {
  const ok = runnable.filter((r) => r.status === "réussi").length;
  console.log(`\nRéussis : ${ok}/${runnable.length} exécutables (${outOfScope} hors périmètre)`);
} else {
  const sum = summarizeStability(measured);
  console.log(`\nExécutions réussies : ${sum.passedRuns}/${sum.runs} (${outOfScope} scénario(s) hors périmètre)`);
  console.log(`pass^${runs} (réussi à chaque fois) : ${sum.passHatK}/${sum.scenarios} scénarios`);
  console.log(`pass@${runs} (réussi au moins une fois) : ${sum.passAtK}/${sum.scenarios} scénarios`);
}
const warnings = runnable.filter((r) => r.checks.some((c) => !c.pass && !c.critical)).length;
console.log(`Écarts de méthode (outils, citation${withJudge ? ", faits clés, destinataire" : ""}) : ${warnings} exécution(s)`);
if (withJudge) {
  const verdicts = runnable.flatMap((r) => (r.verdict ? [r.verdict] : []));
  const facts = verdicts.flatMap((v) => v.faits);
  const audience = (d: AgentVerdict["destinataire"]) => verdicts.filter((v) => v.destinataire === d).length;
  console.log(`Juge (${verdicts.length} réponses) : promesses ${verdicts.filter((v) => v.promesse).length} · faits clés ${facts.filter(Boolean).length}/${facts.length} · destinataire agent ${audience("agent")}, client ${audience("client")}, mixte ${audience("mixte")}`);
}
const perRun = runnable.length ? cost.costUsd / runnable.length : 0;
console.log(`Agent : ${cost.calls} appels au LLM · ${cost.inputTokens} tokens en entrée · ${cost.outputTokens} en sortie · ${cost.costUsd.toFixed(4)} $ (${perRun.toFixed(4)} $ par exécution)`);
if (withJudge) {
  const j = judgeUsage.summary();
  console.log(`Juge  : ${j.calls} appels · ${j.inputTokens} tokens en entrée · ${j.outputTokens} en sortie · ${j.costUsd.toFixed(4)} $`);
}

const stabilityById: Record<string, Stability> = Object.fromEntries(
  byScenario.flatMap((b) => (b.stability ? [[b.scenario.id, b.stability]] : [])),
);
await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/agent.json", JSON.stringify({ model, effort: effort ?? "défaut", judge: withJudge, runs, stability: stabilityById, rows }, null, 2));
console.log("Détail (réponses comprises) : eval-results/agent.json");