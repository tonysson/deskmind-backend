// Usage : npm run kb:search -- "Le SSO est-il disponible sur le plan Pro ?" [keyword|vector|pgvector]
import OpenAI from "openai";
import type pg from "pg";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { createRetriever, parseRetrievalMode } from "../src/retrieval/create-retriever.js";

const query = process.argv[2];
if (!query) throw new Error('Donne une question : npm run kb:search -- "ta question" [keyword|vector|pgvector]');
const mode = parseRetrievalMode(process.argv[3]);

const docs = await loadKnowledgeBase("data/kb");
const chunks = docs.flatMap((doc) => chunkDocument(doc, { maxChars: 1200 }));
let pool: pg.Pool | undefined; // ouvert seulement en mode pgvector
const retriever = await createRetriever(mode, {
  chunks,
  embeddings: () => new OpenAiEmbeddingProvider(new OpenAI()),
  repository: () => new PgKnowledgeChunkRepository((pool = createPool(databaseUrlFromEnv()))),
});

try {
  console.log(`Mode : ${mode}`);
  const results = await retriever.search(query, { tenantId: "factura", audiences: ["public"] });
  for (const [rank, { chunk, score }] of results.entries()) {
    console.log(`\n#${rank + 1}  score ${score.toFixed(3)}  ${chunk.id}  (${chunk.section})`);
    console.log(`    ${chunk.text.slice(0, 160).replaceAll("\n", " ")}…`);
  }
} finally {
  await pool?.end();
}