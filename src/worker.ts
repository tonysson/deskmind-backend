// 5.1c : le WORKER, un processus SÉPARÉ de l'API. Lancement : npm run worker (en dev, dans un 2e terminal).
// En production : la même image Docker que l'API, avec une autre commande (voir la leçon production).
import OpenAI from "openai";
import { PgBoss } from "pg-boss";
import { createPool, databaseUrlFromEnv } from "./db/pool.js";
import { OpenAiEmbeddingProvider } from "./embeddings/openai-embedding-provider.js";
import { startAgentAnswerCleanup } from "./jobs/agent-answer-cleanup.js"; // 9.5b-3
import { parseRetentionDays, startConversationCleanup } from "./jobs/conversation-cleanup.js";
import { startIndexingWorker } from "./jobs/indexing-queue.js";
import { startTicketMemory } from "./jobs/ticket-memory.js";
import { ChunkContextualizer } from "./knowledge/chunk-contextualizer.js";
import { DocumentClassifier } from "./knowledge/document-classifier.js";
import { ImportGuard } from "./knowledge/import-guard.js";
import { PersonalDataReviewer } from "./knowledge/personal-data-review.js";
import { createLlm } from "./llm/create-llm-provider.js";
import { LlmCallLogger } from "./observability/llm-call-logger.js";
import { createLogger } from "./observability/logger.js";
import { TenantCostTracker } from "./observability/tenant-cost-tracker.js";
import { PgAgentAnswerRepository } from "./repositories/agent-answer-repository.js"; // 9.5b-3
import { PgAiCostRepository } from "./repositories/ai-cost-repository.js";
import { PgConversationRepository } from "./repositories/conversation-repository.js";
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "./repositories/knowledge-document-repository.js";
import { PgTicketMemoryRepository } from "./repositories/ticket-memory-repository.js";
import { KnowledgeIngestionService } from "./services/knowledge-ingestion-service.js";
import { TicketMemoryService } from "./services/ticket-memory-service.js";

const logger = createLogger(process.env);
const databaseUrl = databaseUrlFromEnv();
const retentionDays = parseRetentionDays(process.env.CONVERSATION_RETENTION_DAYS); // 5.9a-2 : en premier, une erreur ici arrête tout

// Deux pools : le nôtre (documents, chunks) et celui de pg-boss (ses tables). Même base, connexions séparées.
const pool = createPool(databaseUrl, (err) => logger.error({ event: "db.connection_lost", reason: err.message }, "connexion à la base perdue")); // 8.1b
const boss = new PgBoss({ connectionString: databaseUrl, max: 4 });
boss.on("error", (err) => logger.error({ event: "pgboss.error", err }, "erreur pg-boss")); // sinon : crash du processus

// 5.5c : le garde-fou d'import a besoin du LLM (classification 5.5b). Même assemblage que l'API :
// réessais + compteur de coût, et chaque appel journalisé (operation "kb.classify_document").
// Avec LLM_PROVIDER=fake, le faux LLM ne sait pas classer : les imports web finissent en « Échec » (jamais indexés).
// 7.5c : comme dans server.ts, chaque appel va dans les logs ET sur le compte du client.
const llmCallLogger = new LlmCallLogger(logger);
const tenantCosts = new TenantCostTracker(new PgAiCostRepository(pool), logger);
const { llm } = createLlm(process.env, {
  record: (entry) => {
    llmCallLogger.record(entry);
    if (entry.ok) tenantCosts.track("llm", entry.costUsd);
  },
});
// 5.5d : + la lecture complète en mode signalement (même LLM).
const guard = new ImportGuard(new DocumentClassifier(llm), new PersonalDataReviewer(llm));

const openai = new OpenAI(); // UN client (ses connexions HTTP sont partagées)…
const ingestion = new KnowledgeIngestionService(
  new PgKnowledgeDocumentRepository(pool),
  new PgKnowledgeChunkRepository(pool),
  () => new OpenAiEmbeddingProvider(openai), // … mais un fournisseur (et donc un compteur de tokens) par document
  logger,
  guard,
  // 5.7e : le contexte de chaque chunk (même LLM). Le faux LLM écrirait « Réponse factice » dans l'index : pas de contexte.
  llm.name === "fake" ? null : new ChunkContextualizer(llm),
);

const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 4);
await boss.start();
await startIndexingWorker(boss, ingestion, logger, { concurrency });
await startConversationCleanup(boss, new PgConversationRepository(pool), logger, {
  retentionDays,
  cron: process.env.CONVERSATION_CLEANUP_CRON,
});
await startAgentAnswerCleanup(boss, new PgAgentAnswerRepository(pool), logger); // 9.5b-3
await startTicketMemory(boss, new TicketMemoryService(new PgTicketMemoryRepository(pool), new OpenAiEmbeddingProvider(openai)), logger); // 9.3a
logger.info({ concurrency, retentionDays }, "worker démarré");

// Arrêt propre (Ctrl+C, ou un déploiement qui remplace le conteneur) :
// on ne prend plus de nouvelle tâche, on laisse finir celles en cours (30 s max), puis on rend les connexions.
// Si le processus est tué AVANT la fin, pg-boss remettra la tâche en file à son expiration : rien n'est perdu.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "arrêt demandé : fin des tâches en cours");
    void boss
      .stop({ graceful: true, timeout: 30_000 })
      .then(() => pool.end())
      .then(() => process.exit(0));
  });
}