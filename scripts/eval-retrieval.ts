// Usage : npm run eval:retrieval -- <mode> [--set messy] [--rpm 10] [--compare eval-results/avant/retrieval-hybrid.json]
//   mode : keyword | vector | pgvector | pgkeyword | hybrid | hybrid-rewrite | hybrid-multi | hybrid-rerank | hybrid-rewrite-rerank
// Rejoue les questions de référence et mesure si la recherche retrouve les bons documents.
// 5.6b : --set messy = les mêmes besoins, écrits comme de vrais clients (data/eval/messy_qa.jsonl).
// 5.7b : --rpm 10 = au plus 10 questions par minute (la limite d'une clé d'essai Cohere sur Rerank).
// 5.7f : --compare <fichier> = comparer à un résultat ENREGISTRÉ (le même mode, avant un changement de l'index)
//        au lieu du mode de référence. C'est ainsi qu'on mesure un « avant / après » sur la même recherche.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { CohereClientV2 } from "cohere-ai";
import OpenAI from "openai";
import type pg from "pg";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { audiencesFor, loadGoldenQuestions } from "../src/evals/golden-qa.js";
import { mean, recallAtK, reciprocalRank, uniqueInOrder } from "../src/evals/retrieval-metrics.js";
import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { estimateCostUsd } from "../src/llm/pricing.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { CohereReranker } from "../src/retrieval/cohere-reranker.js";
import { createRetriever, parseRetrievalMode } from "../src/retrieval/create-retriever.js";
import { QueryRewriter } from "../src/retrieval/query-rewriter.js";
import type { RerankInfo } from "../src/retrieval/reranking-retriever.js";
import type { RewriteInfo } from "../src/retrieval/rewriting-retriever.js";

const K = 5;
const K_SMALL = 3; // 5.7b : si le top 3 vaut le top 5, on peut envoyer 3 chunks au LLM au lieu de 5
// parseArgs (Node) : « hybrid --set messy » → positionals ["hybrid"], values.set "messy".
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { set: { type: "string", default: "golden" }, rpm: { type: "string", default: "0" }, compare: { type: "string" } },
});
const mode = parseRetrievalMode(positionals[0]);
const set = values.set;
if (set !== "golden" && set !== "messy") throw new Error(`Jeu inconnu : ${set} (attendu : golden, messy)`);
const minGapMs = Number(values.rpm) > 0 ? 60_000 / Number(values.rpm) : 0; // 0 = pas de pause
// Le mode auquel on compare : *-rerank au même mode SANS reranking ; la réécriture à l'hybride ; le reste à keyword.
const REFERENCE = mode.endsWith("-rerank") ? mode.slice(0, -"-rerank".length) : mode.startsWith("hybrid-") ? "hybrid" : "keyword";
// Le nom du fichier de résultats : celui d'avant pour le golden set (les références déjà enregistrées restent valables).
const resultName = (m: string) => (set === "golden" ? `retrieval-${m}` : `retrieval-${set}-${m}`);

const docs = await loadKnowledgeBase("data/kb");
const chunks = docs.flatMap((doc) => chunkDocument(doc, { maxChars: 1200 }));
const questions = await loadGoldenQuestions(set === "golden" ? "data/eval/golden_qa.jsonl" : "data/eval/messy_qa.jsonl");

// Construire l'index a un coût : on le mesure aussi.
const indexStarted = performance.now();
// Créé seulement si le mode en a besoin : le mode keyword fonctionne sans clé OpenAI.
// new OpenAI() lit la clé dans la variable d'environnement OPENAI_API_KEY (fichier .env).
let embeddings: OpenAiEmbeddingProvider | undefined;
let pool: pg.Pool | undefined; // ouvert seulement en mode pgvector
let lastRewrite: RewriteInfo | undefined; // 5.6b : la réécriture de la question en cours
let lastRerank: RerankInfo | undefined; // 5.7b : le reranking de la question en cours
const retriever = await createRetriever(mode, {
  chunks,
  embeddings: () => (embeddings = new OpenAiEmbeddingProvider(new OpenAI())),
  repository: () => new PgKnowledgeChunkRepository((pool = createPool(databaseUrlFromEnv()))),
  rewriter: () => new QueryRewriter(createLlm(process.env, new LlmUsageLog()).llm),
  onRewrite: (info) => (lastRewrite = info),
  reranker: () => {
    if (!process.env.COHERE_API_KEY) throw new Error("COHERE_API_KEY manquante dans .env");
    return new CohereReranker(new CohereClientV2({ token: process.env.COHERE_API_KEY }), { model: process.env.COHERE_RERANK_MODEL });
  },
  onRerank: (info) => (lastRerank = info),
});
const indexMs = performance.now() - indexStarted;

type Row = {
  id: string; type: string; question: string; expected: string[]; retrieved: string[];
  recall: number; rr: number; leaks: string[]; latencyMs: number;
  rewrite?: RewriteInfo; // 5.6b : les requêtes cherchées, et ce que la réécriture a coûté
  rerank?: RerankInfo; // 5.7b : le modèle, la durée et les unités facturées du reranking
};

// Une question après l'autre (for…of + await) : en parallèle, les latences mesurées se mélangeraient.
const rows: Row[] = [];
for (const q of questions) {
  const started = performance.now();
  // On demande plus de chunks que K : plusieurs chunks d'un même document ne comptent qu'une fois.
  const results = await retriever.search(q.question, { tenantId: q.tenant, audiences: audiencesFor(q) }, 20);
  const latencyMs = performance.now() - started;
  const rewrite = lastRewrite;
  const rerank = lastRerank;
  lastRewrite = undefined;
  lastRerank = undefined;
  const retrieved = uniqueInOrder(results.map((r) => r.chunk.documentId));
  rows.push({
    id: q.id,
    type: q.type,
    question: q.question,
    expected: q.expected_sources,
    retrieved: retrieved.slice(0, K),
    recall: recallAtK(retrieved, q.expected_sources, K),
    rr: reciprocalRank(retrieved, q.expected_sources),
    leaks: retrieved.filter((id) => q.forbidden_sources.includes(id)), // doit TOUJOURS être vide
    latencyMs,
    rewrite,
    rerank,
  });
  // 5.7b : la pause ne compte pas dans la latence mesurée (elle est prise APRÈS).
  const wait = minGapMs - (performance.now() - started);
  if (wait > 0) await sleep(wait);
}

// Les questions sans réponse dans la base ne mesurent pas la recherche : on les évaluera à la génération.
const scored = rows.filter((r) => r.expected.length > 0);

const byType = new Map<string, Row[]>();
for (const row of scored) byType.set(row.type, [...(byType.get(row.type) ?? []), row]);

// 5.7b : recall@3 se recalcule depuis le top 5 enregistré : marche aussi sur les anciens fichiers de référence.
const recallSmall = (r: Pick<Row, "retrieved" | "expected">) => recallAtK(r.retrieved, r.expected, K_SMALL);
const summary = (list: Row[]) => ({
  questions: list.length,
  [`recall@${K_SMALL}`]: Number(mean(list.map(recallSmall)).toFixed(3)),
  [`recall@${K}`]: Number(mean(list.map((r) => r.recall)).toFixed(3)),
  mrr: Number(mean(list.map((r) => r.rr)).toFixed(3)),
});

console.log(`Mode : ${mode} · jeu ${set} · ${scored.length} questions notées (${rows.length - scored.length} sans source attendue)\n`);
console.table({ GLOBAL: summary(scored), ...Object.fromEntries([...byType].map(([type, list]) => [type, summary(list)])) });

const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
console.log(`Construction de l'index : ${(indexMs / 1000).toFixed(1)} s pour ${chunks.length} chunks`);
if (embeddings) {
  const { tokens, costUsd } = embeddings.usage;
  console.log(`Embeddings : ${tokens} tokens, ${costUsd?.toFixed(5)} $ (index + ${questions.length} questions)`);
}
// 5.6b : ce que la réécriture ajoute : des appels LLM, des secondes, et parfois un repli sur la question brute.
const rewrites = rows.flatMap((r) => (r.rewrite ? [r.rewrite] : []));
if (rewrites.length > 0) {
  const cost = rewrites.reduce((sum, r) => sum + (r.model && r.usage ? (estimateCostUsd(r.model, r.usage) ?? 0) : 0), 0);
  const ms = rewrites.map((r) => r.rewriteMs).sort((a, b) => a - b);
  const searches = rewrites.reduce((sum, r) => sum + r.queries.length, 0);
  console.log(
    `Réécriture : ${cost.toFixed(5)} $, p50 ${ms[Math.floor(ms.length * 0.5)]} ms, ` +
      `${(searches / rewrites.length).toFixed(1)} recherches par question, ${rewrites.filter((r) => r.fallback).length} repli(s) sur la question brute`,
  );
}
// 5.7b : ce que le reranking ajoute : des millisecondes, des unités facturées, et parfois un repli sur l'ordre de la recherche.
const reranks = rows.flatMap((r) => (r.rerank ? [r.rerank] : []));
if (reranks.length > 0) {
  const ms = reranks.map((r) => r.rerankMs).sort((a, b) => a - b);
  const units = reranks.reduce((sum, r) => sum + (r.searchUnits ?? 0), 0);
  // 5.7c : la cause de chaque repli, comptée : « rate_limited × 7 » se lit tout de suite.
  const causes = new Map<string, number>();
  for (const r of reranks) if (r.fallback) causes.set(r.error ?? "unknown", (causes.get(r.error ?? "unknown") ?? 0) + 1);
  console.log(
    `Reranking (${reranks[0]!.model}) : p50 ${ms[Math.floor(ms.length * 0.5)]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]} ms, ` +
      `${units} unité(s) facturée(s), ${reranks.filter((r) => r.fallback).length} repli(s) sur l'ordre de la recherche` +
      (causes.size > 0 ? ` (${[...causes].map(([cause, n]) => `${cause} × ${n}`).join(", ")})` : ""),
  );
}
console.log(`Latence de la recherche : p50 ${latencies[Math.floor(latencies.length * 0.5)]?.toFixed(2)} ms, p95 ${latencies[Math.floor(latencies.length * 0.95)]?.toFixed(2)} ms`);

const leaks = rows.filter((r) => r.leaks.length > 0);
console.log(`Fuites de documents interdits : ${leaks.length}${leaks.length > 0 ? " ⚠️ " + leaks.map((r) => r.id).join(", ") : " ✅"}`);

console.log("\nQuestions ratées (aucun document attendu dans le top 5) :");
const misses = scored.filter((r) => r.recall === 0).sort((a, b) => Number(a.type === "pdf") - Number(b.type === "pdf"));
for (const row of misses.slice(0, 12)) {
  console.log(`- ${row.id} [${row.type}] ${row.question}\n    attendu : ${row.expected.join(", ")}\n    trouvé  : ${row.retrieved.slice(0, 3).join(", ") || "(rien)"}`);
  if (row.rewrite) console.log(`    cherché : ${row.rewrite.queries.map((q) => `« ${q} »`).join(" · ")}`);
}

// Comparaison question par question avec la référence : ce qu'on gagne ET ce qu'on perd.
// 5.7f : avec --compare, la référence est le fichier donné (même mode, avant le changement).
const referenceFile = values.compare ?? `eval-results/${resultName(REFERENCE)}.json`;
const referenceName = values.compare ?? REFERENCE;
if (values.compare || mode !== REFERENCE) {
  try {
    const reference = JSON.parse(await readFile(referenceFile, "utf8")) as { rows: Row[] };
    const before = new Map(reference.rows.map((r) => [r.id, r]));
       const gained = scored.filter((r) => before.has(r.id) && r.recall > before.get(r.id)!.recall); // une question NOUVELLE n'est pas « gagnée »
    const lost = scored.filter((r) => r.recall < (before.get(r.id)?.recall ?? 0));
    console.log(`\nComparé à ${referenceName} : ${gained.length} question(s) gagnée(s), ${lost.length} perdue(s)`);
    const refScored = reference.rows.filter((r) => r.expected.length > 0);
    console.log(
      `  recall@${K} ${mean(refScored.map((r) => r.recall)).toFixed(3)} → ${mean(scored.map((r) => r.recall)).toFixed(3)} · ` +
        `MRR ${mean(refScored.map((r) => r.rr)).toFixed(3)} → ${mean(scored.map((r) => r.rr)).toFixed(3)} · ` +
        `recall@${K_SMALL} ${mean(refScored.map(recallSmall)).toFixed(3)} → ${mean(scored.map(recallSmall)).toFixed(3)}`,
    );
    for (const r of gained) console.log(`  + ${r.id} [${r.type}] ${r.question}`);
    for (const r of lost) {
      console.log(`  - ${r.id} [${r.type}] ${r.question}`);
      if (r.rewrite) console.log(`      cherché : ${r.rewrite.queries.map((q) => `« ${q} »`).join(" · ")}`);
    }
  } catch {
    if (values.compare) throw new Error(`Fichier de comparaison illisible : ${values.compare}`);
    console.log(`\n(Pas de référence : lance d'abord npm run eval:retrieval -- ${REFERENCE}${set === "golden" ? "" : ` --set ${set}`})`);
  }
}

// On garde une trace datée : c'est la RÉFÉRENCE à battre aux étapes suivantes.
await mkdir("eval-results", { recursive: true });
await writeFile(`eval-results/${resultName(mode)}.json`, JSON.stringify({ mode, set, k: K, date: new Date().toISOString(), summary: summary(scored), rows }, null, 2));
console.log(`\nDétail enregistré dans eval-results/${resultName(mode)}.json`);
await pool?.end();