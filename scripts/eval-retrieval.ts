// Usage : npm run eval:retrieval -- [keyword|vector]
// Rejoue les questions de référence et mesure si la recherche retrouve les bons documents.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import type pg from "pg";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { audiencesFor, loadGoldenQuestions } from "../src/evals/golden-qa.js";
import { mean, recallAtK, reciprocalRank, uniqueInOrder } from "../src/evals/retrieval-metrics.js";
import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { createRetriever, parseRetrievalMode } from "../src/retrieval/create-retriever.js";

const K = 5;
const REFERENCE = "keyword"; // le mode auquel on compare les autres
const mode = parseRetrievalMode(process.argv[2]);

const docs = await loadKnowledgeBase("data/kb");
const chunks = docs.flatMap((doc) => chunkDocument(doc, { maxChars: 1200 }));
const questions = await loadGoldenQuestions("data/eval/golden_qa.jsonl");

// Construire l'index a un coût : on le mesure aussi.
const indexStarted = performance.now();
// Créé seulement si le mode en a besoin : le mode keyword fonctionne sans clé OpenAI.
// new OpenAI() lit la clé dans la variable d'environnement OPENAI_API_KEY (fichier .env).
let embeddings: OpenAiEmbeddingProvider | undefined;
let pool: pg.Pool | undefined; // ouvert seulement en mode pgvector
const retriever = await createRetriever(mode, {
  chunks,
  embeddings: () => (embeddings = new OpenAiEmbeddingProvider(new OpenAI())),
  repository: () => new PgKnowledgeChunkRepository((pool = createPool(databaseUrlFromEnv()))),
});
const indexMs = performance.now() - indexStarted;

type Row = {
  id: string; type: string; question: string; expected: string[]; retrieved: string[];
  recall: number; rr: number; leaks: string[]; latencyMs: number;
};

// Une question après l'autre (for…of + await) : en parallèle, les latences mesurées se mélangeraient.
const rows: Row[] = [];
for (const q of questions) {
  const started = performance.now();
  // On demande plus de chunks que K : plusieurs chunks d'un même document ne comptent qu'une fois.
  const results = await retriever.search(q.question, { tenantId: q.tenant, audiences: audiencesFor(q) }, 20);
  const latencyMs = performance.now() - started;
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
  });
}

// Les questions sans réponse dans la base ne mesurent pas la recherche : on les évaluera à la génération.
const scored = rows.filter((r) => r.expected.length > 0);

const byType = new Map<string, Row[]>();
for (const row of scored) byType.set(row.type, [...(byType.get(row.type) ?? []), row]);

const summary = (list: Row[]) => ({
  questions: list.length,
  [`recall@${K}`]: Number(mean(list.map((r) => r.recall)).toFixed(3)),
  mrr: Number(mean(list.map((r) => r.rr)).toFixed(3)),
});

console.log(`Mode : ${mode} · ${scored.length} questions notées (${rows.length - scored.length} sans source attendue)\n`);
console.table({ GLOBAL: summary(scored), ...Object.fromEntries([...byType].map(([type, list]) => [type, summary(list)])) });

const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
console.log(`Construction de l'index : ${(indexMs / 1000).toFixed(1)} s pour ${chunks.length} chunks`);
if (embeddings) {
  const { tokens, costUsd } = embeddings.usage;
  console.log(`Embeddings : ${tokens} tokens, ${costUsd?.toFixed(5)} $ (index + ${questions.length} questions)`);
}
console.log(`Latence de la recherche : p50 ${latencies[Math.floor(latencies.length * 0.5)]?.toFixed(2)} ms, p95 ${latencies[Math.floor(latencies.length * 0.95)]?.toFixed(2)} ms`);

const leaks = rows.filter((r) => r.leaks.length > 0);
console.log(`Fuites de documents interdits : ${leaks.length}${leaks.length > 0 ? " ⚠️ " + leaks.map((r) => r.id).join(", ") : " ✅"}`);

console.log("\nQuestions ratées (aucun document attendu dans le top 5) :");
const misses = scored.filter((r) => r.recall === 0).sort((a, b) => Number(a.type === "pdf") - Number(b.type === "pdf"));
for (const row of misses.slice(0, 12)) {
  console.log(`- ${row.id} [${row.type}] ${row.question}\n    attendu : ${row.expected.join(", ")}\n    trouvé  : ${row.retrieved.slice(0, 3).join(", ") || "(rien)"}`);
}

// Comparaison question par question avec la référence : ce qu'on gagne ET ce qu'on perd.
if (mode !== REFERENCE) {
  try {
    const reference = JSON.parse(await readFile(`eval-results/retrieval-${REFERENCE}.json`, "utf8")) as { rows: Row[] };
    const before = new Map(reference.rows.map((r) => [r.id, r]));
    const gained = scored.filter((r) => r.recall > (before.get(r.id)?.recall ?? 0));
    const lost = scored.filter((r) => r.recall < (before.get(r.id)?.recall ?? 0));
    console.log(`\nComparé à ${REFERENCE} : ${gained.length} question(s) gagnée(s), ${lost.length} perdue(s)`);
    for (const r of gained) console.log(`  + ${r.id} [${r.type}] ${r.question}`);
    for (const r of lost) console.log(`  - ${r.id} [${r.type}] ${r.question}`);
  } catch {
    console.log(`\n(Pas de référence : lance d'abord npm run eval:retrieval -- ${REFERENCE})`);
  }
}

// On garde une trace datée : c'est la RÉFÉRENCE à battre aux étapes suivantes.
await mkdir("eval-results", { recursive: true });
await writeFile(`eval-results/retrieval-${mode}.json`, JSON.stringify({ mode, k: K, date: new Date().toISOString(), summary: summary(scored), rows }, null, 2));
console.log(`\nDétail enregistré dans eval-results/retrieval-${mode}.json`);
await pool?.end();