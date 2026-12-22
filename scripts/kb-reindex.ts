// Usage : npm run kb:reindex [-- --tenant factura]
// 5.7f : réindexer les documents DÉJÀ en base, même inchangés. kb:import ne le fait pas : il saute un fichier
// identique (0 appel), et il ne connaît que les fichiers du dépôt, pas les imports faits à l'écran.
// Utile quand ce qui PRODUIT l'index change sans que les documents changent : ici, l'arrivée des contextes
// (5.7e) ; demain, un nouveau prompt de contexte ou un nouveau modèle d'embedding.
// Relancé une 2e fois, il ne coûte rien : contextes repris, vecteurs gardés (les empreintes de 5.4b-3 et 5.7e).
import { parseArgs } from "node:util";
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { ChunkContextualizer } from "../src/knowledge/chunk-contextualizer.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { createLogger } from "../src/observability/logger.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "../src/repositories/knowledge-document-repository.js";
import { KnowledgeIngestionService } from "../src/services/knowledge-ingestion-service.js";

const { values } = parseArgs({ options: { tenant: { type: "string" } } });

const llmUsage = new LlmUsageLog();
const { llm } = createLlm(process.env, llmUsage);
// Sans vrai LLM, ce script ne servirait à rien : il reprendrait les contextes existants et n'en écrirait aucun.
if (llm.name === "fake") throw new Error("LLM_PROVIDER=fake : impossible d'écrire des contextes. Mets LLM_PROVIDER=anthropic dans .env");

const pool = createPool(databaseUrlFromEnv());
const embeddings = new OpenAiEmbeddingProvider(new OpenAI());
const documents = new PgKnowledgeDocumentRepository(pool);
const ingestion = new KnowledgeIngestionService(
  documents,
  new PgKnowledgeChunkRepository(pool),
  () => embeddings, // un document à la fois : une seule instance, son total est affiché à la fin
  createLogger({ ...process.env, LOG_LEVEL: "warn" }), // les lignes ci-dessous suffisent ; on garde les avertissements
  null, // pas de garde-fou : on ne réindexe que des documents déjà validés (voir listForReindex)
  new ChunkContextualizer(llm),
);

try {
  const { reindexable, awaitingReview } = await documents.listForReindex(values.tenant);
  console.log(`${reindexable.length} document(s) à réindexer${values.tenant ? ` (tenant ${values.tenant})` : ""}\n`);

  const started = performance.now();
  let failed = 0;
  for (const id of reindexable) {
    try {
      const outcome = await ingestion.indexDocument(id);
      if (outcome.status === "indexed") {
        const { report: r, context: c } = outcome; // 5.7f : le rapport de contexte vient du service (la seule source fiable)
        const contexts =
          c.failed ? `contextes NON écrits (${c.error}) : indexé sans contexte`
          : outcome.chunkCount === 1 ? "1 seul chunk : pas de contexte"
          : `contextes ${c.generated} écrits, ${c.reused} repris`;
        console.log(
          `${c.failed ? "⚠" : "✓"} ${id} : ${outcome.chunkCount} chunks · ${contexts} · ` +
            `${r.updated + r.added} embeddings recalculés (${outcome.tokens} tokens) · ${c.costUsd.toFixed(5)} $ LLM`,
        );
      } else {
        failed++;
        console.log(`✗ ${id} : ${outcome.status === "failed" ? outcome.error : outcome.status}`);
      }
    } catch (error) {
      failed++;
      console.log(`✗ ${id} : ${error instanceof Error ? error.message : error}`);
    }
  }

  const contexts = llmUsage.summary();
  console.log(
    `\n${reindexable.length - failed} réindexé(s), ${failed} en échec · ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  console.log(`Contextes (LLM) : ${contexts.calls} appels, ${contexts.failures} en échec, ${contexts.costUsd.toFixed(5)} $`);
  console.log(`Embeddings : ${embeddings.usage.tokens} tokens, ${embeddings.usage.costUsd?.toFixed(5)} $`);
  if (awaitingReview.length > 0) {
    console.log(`\nLaissés de côté (importés, pas encore publiés : contextualisés à la publication) :`);
    for (const id of awaitingReview) console.log(`- ${id}`);
  }
  if (failed > 0) process.exitCode = 1;
} finally {
  await pool.end();
}