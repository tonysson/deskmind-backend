// 5.7a : voir ce que le reranker fait d'un classement, AVANT de le brancher où que ce soit.
// Usage : npm run rerank:try                        (3 questions d'exemple)
//         npm run rerank:try -- "ma question"       (la tienne)
// L'hybride cherche LARGE (20 candidats, filtre factura/public), puis Cohere reclasse ces 20 textes.
// Besoin de : DATABASE_URL, OPENAI_API_KEY, COHERE_API_KEY (et COHERE_RERANK_MODEL si tu veux un autre modèle).
import { CohereClientV2 } from "cohere-ai";
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { CohereReranker } from "../src/retrieval/cohere-reranker.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { indexedText } from "../src/retrieval/retriever.js";

const CANDIDATES = 20; // ce que la recherche ramène
const KEEP = 5; // ce qu'on garderait pour le LLM

const EXAMPLES = [
  "J'ai été prélevé deux fois, sous quel délai suis-je remboursé ?", // QA-013 : le bon chunk est cgv#4 (Art. 7)
  "Quel est le montant de l'indemnité forfaitaire pour frais de recouvrement ?", // QA-027 : ratée par l'hybride
  "Un client peut-il payer une facture en USD via Factura Pay ?", // QA-071 : 2 documents attendus, dont faq-en
];

const apiKey = process.env.COHERE_API_KEY;
if (!apiKey) throw new Error("COHERE_API_KEY manquante dans .env");

const questions = process.argv.slice(2).length > 0 ? process.argv.slice(2) : EXAMPLES;
const pool = createPool(databaseUrlFromEnv());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const reranker = new CohereReranker(new CohereClientV2({ token: apiKey }), { model: process.env.COHERE_RERANK_MODEL });

try {
  console.log(`Reranker : ${reranker.model} · ${CANDIDATES} candidats → on en garde ${KEEP}`);
  for (const question of questions) {
    const searchStarted = performance.now();
    const candidates = await retriever.search(question, { tenantId: "factura", audiences: ["public"] }, CANDIDATES);
    const searchMs = Math.round(performance.now() - searchStarted);
    // Le reranker lit le MÊME texte que la recherche : titre + section + texte du chunk.
    const result = await reranker.rerank(question, candidates.map((c) => indexedText(c.chunk)), KEEP);

    console.log(`\n« ${question} »`);
    console.log(`  recherche ${searchMs} ms · rerank ${result.durationMs} ms · ${result.searchUnits ?? "?"} unité(s) facturée(s)`);
    console.log("  après  avant  score   chunk");
    for (const [rank, item] of result.ranking.entries()) {
      const chunk = candidates[item.index]!.chunk;
      const before = item.index + 1;
      const move = before === rank + 1 ? " " : before > rank + 1 ? "↑" : "↓";
      console.log(`  #${rank + 1}     #${String(before).padEnd(2)} ${move}  ${item.score.toFixed(3)}   ${chunk.id}  (${chunk.section.split(" > ").at(-1)})`);
    }
    const lost = candidates.slice(0, KEEP).filter((c, i) => !result.ranking.some((r) => r.index === i));
    if (lost.length > 0) console.log(`  sortis du top ${KEEP} : ${lost.map((c) => c.chunk.id).join(", ")}`);
  }
} finally {
  await pool.end();
}