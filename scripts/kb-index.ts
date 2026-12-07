// Usage : npm run kb:index
// Calcule les vecteurs des chunks et les enregistre dans PostgreSQL. Ne recalcule que ce qui a changé.
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { indexKnowledgeBase } from "../src/knowledge/index-knowledge-base.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";

const pool = createPool(databaseUrlFromEnv());
const embeddings = new OpenAiEmbeddingProvider(new OpenAI());

try {
  const docs = await loadKnowledgeBase("data/kb");
  const chunks = docs.flatMap((doc) => chunkDocument(doc, { maxChars: 1200 }));

  const started = performance.now();
  const report = await indexKnowledgeBase(chunks, new PgKnowledgeChunkRepository(pool), embeddings);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  console.log(`${chunks.length} chunks · ${report.added} ajoutés, ${report.updated} mis à jour, ` +
    `${report.unchanged} inchangés, ${report.deleted} supprimés · ${seconds} s`);
  console.log(`Embeddings : ${embeddings.usage.tokens} tokens, ${embeddings.usage.costUsd?.toFixed(5)} $`);
} finally {
  await pool.end();
}