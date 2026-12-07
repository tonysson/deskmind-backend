// Usage : npm run ask -- "J'ai été prélevé deux fois, sous quel délai suis-je remboursé ?"
// Le RAG complet en ligne de commande : recherche hybride + réponse du LLM avec ses sources.
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "../src/retrieval/hybrid-retriever.js";
import { AskService } from "../src/services/ask-service.js";

const question = process.argv[2];
if (!question) throw new Error('Donne une question : npm run ask -- "ta question"');

const pool = createPool(databaseUrlFromEnv());
const usage = new LlmUsageLog();
const { llm, streamer } = createLlm(process.env, usage)
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));

try {
 const result = await new AskService(retriever, llm, streamer).ask(question, { tenantId: "factura", audiences: ["public"] });

  console.log(`\n${result.answer}\n`);
  console.log(result.answered ? "Sources citées :" : "(pas de réponse dans la base)");
  for (const c of result.citations) console.log(`  - ${c.chunkId}  (${c.title} > ${c.section})`);
  console.log(`\nModèle : ${result.model ?? "non appelé"}`);
  const cost = usage.summary();
  console.log(`LLM : ${cost.inputTokens} tokens en entrée, ${cost.outputTokens} en sortie, ${cost.costUsd.toFixed(5)} $`);
  console.log(`Temps : recherche ${result.timings.retrievalMs.toFixed(0)} ms, LLM ${result.timings.llmMs.toFixed(0)} ms`);
} finally {
  await pool.end();
}