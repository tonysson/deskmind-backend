// 5.1c : le WORKER, un processus SÉPARÉ de l'API. Lancement : npm run worker (en dev, dans un 2e terminal).
// En production : la même image Docker que l'API, avec une autre commande (voir la leçon production).
import OpenAI from "openai";
import { PgBoss } from "pg-boss";
import { createPool, databaseUrlFromEnv } from "./db/pool.js";
import { OpenAiEmbeddingProvider } from "./embeddings/openai-embedding-provider.js";
import { startIndexingWorker } from "./jobs/indexing-queue.js";
import { createLogger } from "./observability/logger.js";
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "./repositories/knowledge-document-repository.js";
import { KnowledgeIngestionService } from "./services/knowledge-ingestion-service.js";

const logger = createLogger(process.env);
const databaseUrl = databaseUrlFromEnv();

// Deux pools : le nôtre (documents, chunks) et celui de pg-boss (ses tables). Même base, connexions séparées.
const pool = createPool(databaseUrl);
const boss = new PgBoss({ connectionString: databaseUrl, max: 4 });
boss.on("error", (err) => logger.error({ event: "pgboss.error", err }, "erreur pg-boss")); // sinon : crash du processus

const openai = new OpenAI(); // UN client (ses connexions HTTP sont partagées)…
const ingestion = new KnowledgeIngestionService(
  new PgKnowledgeDocumentRepository(pool),
  new PgKnowledgeChunkRepository(pool),
  () => new OpenAiEmbeddingProvider(openai), // … mais un fournisseur (et donc un compteur de tokens) par document
  logger,
);

const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 4);
await boss.start();
await startIndexingWorker(boss, ingestion, logger, { concurrency });
logger.info({ concurrency }, "worker d'indexation démarré");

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