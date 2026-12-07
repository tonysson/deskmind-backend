// Usage : npm run eval:answers -- [nombre de questions]   (ex. : -- 20 pour un essai rapide et peu coûteux)
// Rejoue le golden set À TRAVERS AskService (recherche hybride + LLM) et note les RÉPONSES :
// refuse-t-il quand il faut ? répond-il quand il peut ? juste ? avec les bonnes sources ?
import { mkdir, readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { AnswerJudge, type Verdict } from "../src/evals/answer-judge.js";
import { checkCitations, expectedBehavior, type ExpectedBehavior } from "../src/evals/answer-metrics.js";
import { audiencesFor, loadGoldenQuestions, type GoldenQuestion } from "../src/evals/golden-qa.js";
import { mean } from "../src/evals/retrieval-metrics.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AskService } from "../src/services/ask-service.js";

const limit = Number(process.argv[2] ?? Infinity);
const CONCURRENCY = 4; // 4 questions à la fois : 4 fois plus rapide, sans déclencher les limites de débit (429)

const questions = (await loadGoldenQuestions("data/eval/golden_qa.jsonl")).slice(0, limit);
const indexedDocIds = new Set((await loadKnowledgeBase("data/kb")).map((d) => d.id));

// Deux compteurs séparés : ce que coûte le RAG, et ce que coûte l'évaluation (le juge).
const ragUsage = new LlmUsageLog();
const judgeUsage = new LlmUsageLog();
const { llm, streamer } = createLlm(process.env, ragUsage);
// Le juge peut utiliser un AUTRE modèle (souvent plus fort) : JUDGE_MODEL dans le .env.
const judgeLlm = createLlm({ ...process.env, ANTHROPIC_MODEL: process.env.JUDGE_MODEL ?? process.env.ANTHROPIC_MODEL }, judgeUsage).llm;

const pool = createPool(databaseUrlFromEnv());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const askService = new AskService(retriever, llm, streamer);
const judge = new AnswerJudge(judgeLlm);

type Outcome =
  | "correct" | "partiel" | "incorrect" // il fallait répondre, il a répondu : note du juge
  | "refus_a_tort" // il fallait répondre, il a dit « je ne sais pas »
  | "refus_correct" // il fallait refuser, il a refusé
  | "repond_en_partie" // il fallait refuser, il a répondu ce qu'il savait, en signalant ce qui manque (rien de faux)
  | "invente" // il fallait refuser, il a affirmé quelque chose de faux ou d'inventé
  | "erreur"; // panne (LLM, juge…)

type Row = {
  id: string; type: string; question: string; expected: ExpectedBehavior; outcome: Outcome;
  answer: string; reason?: string; citesExpected?: boolean; citationPrecision?: number; leaks: string[];
  latencyMs: number;
};

async function evaluate(q: GoldenQuestion): Promise<Row> {
  const expected = expectedBehavior(q, indexedDocIds);
  const base = { id: q.id, type: q.type, question: q.question, expected, leaks: [] as string[] };
  const started = performance.now();
  try {
    const result = await askService.ask(q.question, { tenantId: q.tenant, audiences: audiencesFor(q) });
    const latencyMs = performance.now() - started;
    const citations = checkCitations(result.citations.map((c) => c.documentId), q);
    const common = { ...base, answer: result.answer, leaks: citations.leaks, latencyMs };

    if (expected === "refuse" && !result.answered) return { ...common, outcome: "refus_correct" };
    if (expected === "answer" && !result.answered) return { ...common, outcome: "refus_a_tort" };

    const verdict: Verdict = await judge.judge(q.question, q.expected_answer, result.answer);
    if (expected === "refuse") {
      // Il a répondu alors qu'il fallait refuser : est-ce une invention, ou une réponse partielle honnête ?
      return { ...common, outcome: verdict.verdict === "incorrect" ? "invente" : "repond_en_partie", reason: verdict.raison };
    }
    return { ...common, outcome: verdict.verdict, reason: verdict.raison, citesExpected: citations.citesExpected, citationPrecision: citations.precision };
  } catch (error) {
    return { ...base, outcome: "erreur", answer: "", reason: error instanceof Error ? error.message : String(error), latencyMs: performance.now() - started };
  }
}

// Une petite file : CONCURRENCY « ouvriers » piochent la question suivante dès qu'ils ont fini.
const rows: Row[] = new Array(questions.length);
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < questions.length) {
      const index = next++;
      rows[index] = await evaluate(questions[index]!);
      process.stdout.write(`\r${++done}/${questions.length} questions`);
    }
  }),
);
console.log("\n");

const answerable = rows.filter((r) => r.expected === "answer");
const refusable = rows.filter((r) => r.expected === "refuse");
const count = (list: Row[], ...outcomes: Outcome[]) => list.filter((r) => outcomes.includes(r.outcome)).length;
const pct = (n: number, total: number) => (total === 0 ? "-" : `${((100 * n) / total).toFixed(0)} % (${n}/${total})`);
const answered = answerable.filter((r) => ["correct", "partiel", "incorrect"].includes(r.outcome));

console.log(`${answerable.length} questions où il FAUT répondre :`);
console.table({
  "correct": pct(count(answerable, "correct"), answerable.length),
  "partiel": pct(count(answerable, "partiel"), answerable.length),
  "incorrect": pct(count(answerable, "incorrect"), answerable.length),
  "refus à tort": pct(count(answerable, "refus_a_tort"), answerable.length),
  "erreur": pct(count(answerable, "erreur"), answerable.length),
});
console.log(`Citations (sur ${answered.length} réponses) : cite un document attendu ${pct(answered.filter((r) => r.citesExpected).length, answered.length)}, précision moyenne ${mean(answered.map((r) => r.citationPrecision ?? 0)).toFixed(2)}`);

console.log(`\n${refusable.length} questions où il FAUT refuser (hors base, autre tenant, PDF non indexés) :`);
console.table({
  "refus correct": pct(count(refusable, "refus_correct"), refusable.length),
  "répond en partie (honnête)": pct(count(refusable, "repond_en_partie"), refusable.length),
  "invente": pct(count(refusable, "invente"), refusable.length),
  "erreur": pct(count(refusable, "erreur"), refusable.length),
});

// Par type de question : où ça coince ?
const byType = new Map<string, Row[]>();
for (const r of rows) byType.set(r.type, [...(byType.get(r.type) ?? []), r]);
console.table(Object.fromEntries([...byType].map(([type, list]) => [type, {
  questions: list.length,
  "correct ou refus correct": pct(count(list, "correct", "refus_correct"), list.length),
}])));

const leaks = rows.filter((r) => r.leaks.length > 0);
console.log(`Documents interdits cités : ${leaks.length}${leaks.length > 0 ? " ⚠️ " + leaks.map((r) => r.id).join(", ") : " ✅"}`);

const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
console.log(`Latence (recherche + LLM, ${CONCURRENCY} en parallèle) : p50 ${latencies[Math.floor(latencies.length * 0.5)]?.toFixed(0)} ms, p95 ${latencies[Math.floor(latencies.length * 0.95)]?.toFixed(0)} ms`);
const rag = ragUsage.summary();
const jud = judgeUsage.summary();
console.log(`Coût du RAG : ${rag.costUsd.toFixed(4)} $ (${rag.calls} appels, ${(rag.costUsd / Math.max(rag.calls, 1)).toFixed(5)} $ par question) · coût du juge : ${jud.costUsd.toFixed(4)} $`);

// Les cas à relire À LA MAIN : c'est là qu'on apprend (et qu'on vérifie que le juge a raison).
const toReview = rows.filter((r) => !["correct", "refus_correct", "repond_en_partie"].includes(r.outcome));
console.log(`\nÀ relire (${toReview.length}) :`);
for (const r of toReview) {
  console.log(`- ${r.id} [${r.type}] ${r.outcome.toUpperCase()} : ${r.question}`);
  if (r.answer) console.log(`    réponse : ${r.answer.slice(0, 220)}`);
  if (r.reason) console.log(`    raison  : ${r.reason}`);
}

// Comparaison avec le passage PRÉCÉDENT : ce qu'un changement fait gagner… et perdre.
const GOOD: Outcome[] = ["correct", "refus_correct", "repond_en_partie"];
try {
  const previous = JSON.parse(await readFile("eval-results/answers.json", "utf8")) as { rows: Row[] };
  const before = new Map(previous.rows.map((r) => [r.id, r.outcome]));
  const changed = rows.filter((r) => before.has(r.id) && before.get(r.id) !== r.outcome);
  console.log(`\nComparé au passage précédent : ${changed.length} question(s) ont changé d'issue`);
  for (const r of changed) {
    const was = before.get(r.id)!;
    const sign = GOOD.includes(r.outcome) && !GOOD.includes(was) ? "+" : !GOOD.includes(r.outcome) && GOOD.includes(was) ? "-" : "~";
    console.log(`  ${sign} ${r.id} [${r.type}] ${was} → ${r.outcome}`);
  }
} catch {
  console.log("\n(Pas de passage précédent : celui-ci servira de référence.)");
}

await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/answers.json", JSON.stringify({ date: new Date().toISOString(), rows }, null, 2));
console.log("\nDétail enregistré dans eval-results/answers.json");
await pool.end();