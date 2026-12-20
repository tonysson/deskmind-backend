import OpenAI from "openai";
import { PgBoss } from "pg-boss";
import { computeRefundTool } from "./agent/tools/compute-refund.js";
import { getCustomerAccountTool } from "./agent/tools/get-customer-account.js";
import { getInvoicesTool } from "./agent/tools/get-invoices.js";
import { proposeRefundTool } from "./agent/tools/propose-refund.js";
import { searchKnowledgeTool } from "./agent/tools/search-knowledge.js";
import { ToolRegistry } from "./agent/tools/tool-registry.js";
import { createApp } from "./app.js";
import { JwtTokenVerifier } from "./auth/jwt.js";
import { JsonFileBillingClient } from "./clients/billing-client.js";
import { JsonFileCrmClient } from "./clients/crm-client.js";
import { appName } from "./config.js";
import { seedTickets } from "./data/seed-tickets.js";
import { createPool, databaseUrlFromEnv } from "./db/pool.js";
import { OpenAiEmbeddingProvider } from "./embeddings/openai-embedding-provider.js";
import { PgBossIndexingQueue } from "./jobs/indexing-queue.js";
import { createLlm } from "./llm/create-llm-provider.js";
import { postgresRateLimiters, rateLimitConfigFromEnv } from "./middlewares/rate-limit.js";
import { LlmCallLogger } from "./observability/llm-call-logger.js";
import { createLogger } from "./observability/logger.js";
import { PgApprovalRequestRepository } from "./repositories/approval-request-repository.js";
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "./repositories/knowledge-document-repository.js";
import { KnowledgeDocumentService } from "./services/knowledge-document-service.js";
import { KnowledgeSourceService } from "./services/knowledge-source-service.js";
import { SearchSandboxService } from "./services/search-sandbox-service.js";
import { InMemoryTicketRepository } from "./repositories/ticket-repository.js";
import { HybridRetriever } from "./retrieval/hybrid-retriever.js";
import { AgentService } from "./services/agent-service.js";
import { ApprovalService } from "./services/approval-service.js";
import { AskService } from "./services/ask-service.js";
import { TicketService } from "./services/ticket-service.js";
import { TicketSummaryService } from "./services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "./services/ticket-summary-stream-service.js";

// Racine de composition : le SEUL endroit qui choisit les implémentations.
const logger = createLogger(process.env);
const { llm, streamer } = createLlm(process.env, new LlmCallLogger(logger));

const tokenVerifier = new JwtTokenVerifier(process.env.JWT_SECRET ?? "");

const ticketService = new TicketService(new InMemoryTicketRepository(seedTickets));
const ticketSummaryService = new TicketSummaryService(ticketService, llm);
const ticketSummaryStreamService = new TicketSummaryStreamService(ticketService, streamer);

// RAG : UN pool PostgreSQL pour toute l'application, la recherche hybride, puis le service de questions.
// Fail fast : sans DATABASE_URL ou OPENAI_API_KEY, le serveur refuse de démarrer (message clair tout de suite).
const pool = createPool(databaseUrlFromEnv());
const chunks = new PgKnowledgeChunkRepository(pool); // UN repository : la recherche ET l'extrait des sources (4.4b)
const embeddings = new OpenAiEmbeddingProvider(new OpenAI()); // 5.4c-1 : partagé par /ask et le bac à sable
const retriever = new HybridRetriever(chunks, embeddings);
const knowledgeSourceService = new KnowledgeSourceService(chunks);
const askService = new AskService(retriever, llm, streamer);
const searchSandboxService = new SearchSandboxService(chunks, embeddings); // 5.4c-1 : mêmes chunks, même modèle que /ask

// 5.1d-2 : l'import de documents. L'API est un PRODUCTEUR : elle dépose les tâches, le worker (autre processus) les traite.
const boss = new PgBoss({ connectionString: databaseUrlFromEnv(), max: 2 });
boss.on("error", (err) => logger.error({ event: "pgboss.error", err }, "erreur pg-boss"));
await boss.start();
const knowledgeDocumentService = new KnowledgeDocumentService(
  new PgKnowledgeDocumentRepository(pool),
  await PgBossIndexingQueue.create(boss),
  logger,
  chunks, // 5.4a : l'explorateur de chunks lit le même repository que la recherche
);

// Agent : les clients des systèmes métier, les outils derrière le registre, puis la boucle.
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
// Les données du kit sont datées du 2026-11-28 : AGENT_TODAY permet de « jouer » à cette date. En production : absent.
const today = () => process.env.AGENT_TODAY ?? new Date().toISOString().slice(0, 10);
// Validation humaine : le MÊME repository pour l'outil (crée les demandes) et le service (les tranche).
const approvals = new PgApprovalRequestRepository(pool);
const approvalService = new ApprovalService(approvals, logger);
const tools = new ToolRegistry(
  [
    getCustomerAccountTool(crm),
    getInvoicesTool(billing),
    searchKnowledgeTool(retriever),
    computeRefundTool(billing, crm, { today }),
    proposeRefundTool(billing, crm, approvals, { today }),
  ],
  { logger },
);
const effort = process.env.AGENT_EFFORT;
const agentService = new AgentService(llm, tools, {
  logger,
  streamer, // 4.5b : la réponse de l'agent s'écrit au fil de l'eau
  today,
  tenantName: (tenantId) => ({ factura: "Factura", stocky: "Stocky" })[tenantId] ?? tenantId,
  ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
});

const corsOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:5173").split(",").map((o) => o.trim());

const port = Number(process.env.PORT ?? 3000);
const server = createApp({
  approvalService,
  ticketService,
  ticketSummaryService,
  ticketSummaryStreamService,
  askService,
  agentService,
  knowledgeSourceService,
  knowledgeDocumentService,
  searchSandboxService,
  tokenVerifier,
  logger,
  corsOrigins,
  // Les compteurs dans PostgreSQL : la limite tient même avec plusieurs serveurs (3.7e-2).
  rateLimiters: postgresRateLimiters(pool, rateLimitConfigFromEnv(process.env)),
}).listen(
  port,
  () => {
    logger.info({ port, llm: llm.name, retrieval: retriever.mode }, `${appName} démarré`);
  },
);

// Arrêt propre (Ctrl+C, ou un déploiement qui remplace le conteneur) : on finit les requêtes en cours, puis on rend les connexions.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "arrêt demandé");
    server.close(() => {
      void boss
        .stop({ graceful: false }) // l'API ne traite aucune tâche : rien à attendre
        .then(() => pool.end())
        .then(() => process.exit(0));
    });
  });
}