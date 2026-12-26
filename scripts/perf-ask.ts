// 7.1 : où partent le TEMPS et l'ARGENT d'une question posée à /ask ?
// Usage : npm run perf:ask                          (8 questions × 3 passages, environ 3 minutes)
//         npm run perf:ask -- --name effort-low     (un autre nom de fichier, pour comparer deux versions)
// Le même chemin que server.ts (réécriture, recherche, reranking, réponse), SANS le cache des réponses.
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { CohereClientV2 } from "cohere-ai";
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { median } from "../src/evals/agent-stability.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import type { PastExchange } from "../src/repositories/conversation-repository.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { CohereReranker } from "../src/retrieval/cohere-reranker.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { QueryRewriter } from "../src/retrieval/query-rewriter.js";
import { type RerankInfo, RerankingRetriever } from "../src/retrieval/reranking-retriever.js";
import { type RewriteInfo, RewritingRetriever } from "../src/retrieval/rewriting-retriever.js";
import { AskService, type AskResult } from "../src/services/ask-service.js";
import { StandaloneQuestionWriter } from "../src/services/standalone-question-writer.js";

// Tarif public de Cohere Rerank 4 Fast, relevé le 26/12/2026 : 2 $ pour 1 000 recherches. Clé d'essai : 0 $.
const RERANK_USD_PER_UNIT = 0.002;
// La clé d'essai Cohere accepte 10 rerankings par minute : un départ toutes les 7 secondes au plus.
const MIN_GAP_MS = 7_000;

const PRICE: PastExchange = { question: "Combien coûte le plan Pro ?", answer: "Le plan Pro coûte 39 € HT par mois, avec 5 utilisateurs inclus." };

// TOUJOURS les mêmes questions : sinon, on comparerait deux questionnaires, pas deux versions du code.
const QUESTIONS: { text: string; history?: PastExchange[] }[] = [
  { text: "Combien coûte le plan Pro par mois ?" },
  { text: "J'ai été prélevé deux fois, sous quel délai suis-je remboursé ?" },
  { text: "Quel est le calendrier par défaut des relances ?" },
  { text: "Le PDF d'une facture de 600 lignes ne se génère pas, pourquoi ?" },
  { text: "salut, mon associé voudrait aussi avoir accès au compte mais on est en starter, c'est possible ou pas ??" },
  { text: "et si je paie à l'année ?", history: [PRICE] },
  { text: "on est 8, ça fait combien ?", history: [PRICE] },
  { text: "et en Business ?", history: [PRICE] },
];

const { values } = parseArgs({ options: { runs: { type: "string", default: "3" }, name: { type: "string", default: "reference" } } });
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs attend un entier entre 1 et 10");
if (!/^[a-z0-9-]+$/.test(values.name)) throw new Error("--name attend des minuscules, des chiffres et des tirets");
if (process.env.LLM_PROVIDER !== "anthropic") throw new Error("LLM_PROVIDER=anthropic attendu : on mesure le vrai modèle");
if (!process.env.COHERE_API_KEY) throw new Error("COHERE_API_KEY manquante dans .env");

const STEPS = ["compléter la question", "réécrire", "embedding", "PostgreSQL", "reranking", "répondre"] as const;
type Step = (typeof STEPS)[number];

interface Measure {
  question: string;
  understoodAs: string; // 7.3 : la question complétée (identique pour une question simple)
  answer: string; // 7.3 : pour vérifier à l'œil que la réponse est restée juste
  followUp: boolean;
  totalMs: number; // de la question à la fin de la réponse
  firstWordMs: number | null; // de la question au premier mot affiché (null = « je ne sais pas »)
  ms: Record<Step, number>;
  usd: Record<Step, number>;
  queries: number; // combien de recherches la réécriture a demandées
  answerTokens: number; // tokens ÉCRITS pour la réponse (réflexion comprise)
  answerWords: number; // mots réellement affichés
  fallbacks: string[]; // une étape en échec : sa mesure ne vaut rien
}

const zero = (): Record<Step, number> => ({
  "compléter la question": 0, "réécrire": 0, embedding: 0, PostgreSQL: 0, reranking: 0, "répondre": 0,
});

const pool = createPool(databaseUrlFromEnv());
const openai = new OpenAI();
const cohere = new CohereClientV2({ token: process.env.COHERE_API_KEY });

// Tout est NEUF pour chaque question : les compteurs ne peuvent pas se mélanger.
async function measure({ text, history }: (typeof QUESTIONS)[number]): Promise<Measure> {
  const ms = zero();
  const usd = zero();
  const llmLog = new LlmUsageLog();
  const { llm, streamer } = createLlm(process.env, llmLog);
  const embeddings = new OpenAiEmbeddingProvider(openai);
  const repository = new PgKnowledgeChunkRepository(pool);
  let rewrite: RewriteInfo | undefined;
  let rerank: RerankInfo | undefined;

  // Deux recherches partent EN PARALLÈLE : on attend la plus lente. On garde donc le maximum, pas la somme.
  const slowest = async <T>(step: Step, work: Promise<T>): Promise<T> => {
    const started = performance.now();
    const result = await work;
    ms[step] = Math.max(ms[step], performance.now() - started);
    return result;
  };
  const embedQueries = embeddings.embedQueries.bind(embeddings);
  embeddings.embedQueries = (texts) => slowest("embedding", embedQueries(texts));
  const searchHybrid = repository.searchHybrid.bind(repository);
  repository.searchHybrid = (params) => slowest("PostgreSQL", searchHybrid(params));

  const hybrid = new HybridRetriever(repository, embeddings);
  const rewriting = new RewritingRetriever(hybrid, new QueryRewriter(llm), {
    includeOriginal: false,
    onRewrite: (info) => (rewrite = info),
  });
  const reranker = new CohereReranker(cohere, { model: process.env.COHERE_RERANK_MODEL });

  const started = performance.now();
  const question = history ? await new StandaloneQuestionWriter(llm).write(history, text) : text;
  const completedMs = performance.now() - started;
  // 7.3 : la même règle que ask-controller.ts. Une question complétée est déjà propre : pas de réécriture.
  const retriever = new RerankingRetriever(question === text ? rewriting : hybrid, reranker, { onRerank: (info) => (rerank = info) });
  const ask = new AskService(retriever, llm, streamer);
  let done: AskResult | undefined;
  for await (const event of ask.stream(question, { tenantId: "factura", audiences: ["public"] })) {
    if (event.type === "done") done = event;
  }
  const totalMs = performance.now() - started;
  if (!done) throw new Error("flux terminé sans événement done");

  const llmCalls = (operation: string) => llmLog.records.filter((r) => r.operation === operation);
  const llmCost = (operation: string) => llmCalls(operation).reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  if (history) ms["compléter la question"] = completedMs;
  usd["compléter la question"] = llmCost("kb.standalone_question");
  ms["réécrire"] = rewrite?.rewriteMs ?? 0;
  usd["réécrire"] = llmCost("kb.rewrite_query");
  usd.embedding = embeddings.usage.costUsd ?? 0;
  ms.reranking = rerank?.rerankMs ?? 0;
  usd.reranking = (rerank?.searchUnits ?? 0) * RERANK_USD_PER_UNIT;
  ms["répondre"] = done.timings.llmMs;
  usd["répondre"] = llmCost("kb.ask");

  return {
    question: text,
    understoodAs: question,
    answer: done.answer,
    followUp: history !== undefined,
    totalMs,
    firstWordMs: done.timings.firstTokenMs === undefined ? null : completedMs + done.timings.firstTokenMs,
    ms,
    usd,
    queries: rewrite?.queries.length ?? 0,
    answerTokens: llmCalls("kb.ask").reduce((sum, r) => sum + r.outputTokens, 0),
    answerWords: done.answer.split(/\s+/).filter(Boolean).length,
    fallbacks: [...(rewrite?.fallback ? ["réécriture"] : []), ...(rerank?.fallback ? [`reranking (${rerank.error})`] : [])],
  };
}

const seconds = (value: number) => (value / 1000).toFixed(2);
const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

function report(title: string, list: Measure[]): void {
  if (list.length === 0) return;
  const totalUsd = mean(list.map((m) => STEPS.reduce((sum, step) => sum + m.usd[step], 0)));
  const totalMs = median(list.map((m) => m.totalMs));
  console.log(`\n${title} (${list.length} mesures)`);
  console.table(
    Object.fromEntries(
      STEPS.map((step) => {
        const times = list.map((m) => m.ms[step]);
        const cost = mean(list.map((m) => m.usd[step]));
        return [
          step,
          {
            "médiane (s)": seconds(median(times)),
            "max (s)": seconds(Math.max(...times)),
            "part du temps": `${Math.round((median(times) / totalMs) * 100)} %`,
            "coût moyen ($)": cost.toFixed(6),
            "part du coût": totalUsd > 0 ? `${Math.round((cost / totalUsd) * 100)} %` : "-",
          },
        ];
      }),
    ),
  );
  const first = list.flatMap((m) => (m.firstWordMs === null ? [] : [m.firstWordMs]));
  console.log(`Premier mot : ${first.length ? `${seconds(median(first))} s` : "-"} · Réponse complète : ${seconds(totalMs)} s (médianes)`);
  console.log(`Coût : ${totalUsd.toFixed(5)} $ par question, soit ${(totalUsd * 1000).toFixed(2)} $ pour 1 000 questions`);
  console.log(`Réponse : ${Math.round(median(list.map((m) => m.answerTokens)))} tokens écrits pour ${Math.round(median(list.map((m) => m.answerWords)))} mots affichés (médianes)`);
}

const measures: Measure[] = [];
try {
  let lastStart = performance.now();
  await measure(QUESTIONS[0]!); // un tour de chauffe, NON compté : les premières connexions sont toujours plus lentes
  for (let run = 1; run <= runs; run++) {
    for (const question of QUESTIONS) {
      await sleep(Math.max(0, MIN_GAP_MS - (performance.now() - lastStart)));
      lastStart = performance.now();
      measures.push(await measure(question));
      process.stdout.write(`\r${measures.length}/${runs * QUESTIONS.length} mesures`);
    }
  }
} finally {
  await pool.end();
}

// Une étape en échec est très rapide ou très lente : on l'écarte, et on le DIT.
const valid = measures.filter((m) => m.fallbacks.length === 0);
console.log("");
report("QUESTION SIMPLE", valid.filter((m) => !m.followUp));
report("QUESTION DE SUIVI", valid.filter((m) => m.followUp));
if (valid.length < measures.length) {
  console.log(`\n⚠ ${measures.length - valid.length} mesure(s) écartée(s) : ${[...new Set(measures.flatMap((m) => m.fallbacks))].join(", ")}`);
}

// 7.3 : aucune éval ne note les questions de suivi. On montre donc les réponses du dernier passage, à relire à l'œil.
console.log("\nRéponses aux questions de suivi (dernier passage) :");
for (const m of measures.slice(-QUESTIONS.length).filter((m) => m.followUp)) {
  console.log(`- « ${m.question} » → ${m.understoodAs}\n    ${m.answer}`);
}

const file = `eval-results/perf-ask-${values.name}.json`;
await mkdir("eval-results", { recursive: true });
await writeFile(file, JSON.stringify({ date: new Date().toISOString(), model: process.env.ANTHROPIC_MODEL ?? null, runs, measures }, null, 2));
console.log(`\nDétail : ${file}`);