import OpenAI from "openai";
import { postgresRateLimiters, rateLimitConfigFromEnv } from "./middlewares/rate-limit.js";
import { computeRefundTool } from "./agent/tools/compute-refund.js";
import { getCustomerAccountTool } from "./agent/tools/get-customer-account.js";
import { getInvoicesTool } from "./agent/tools/get-invoices.js";
import { proposeRefundTool } from "./agent/tools/propose-refund.js"; // 3.5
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
import { createLlm } from "./llm/create-llm-provider.js";
import { LlmCallLogger } from "./observability/llm-call-logger.js";
import { createLogger } from "./observability/logger.js";
import { PgApprovalRequestRepository } from "./repositories/approval-request-repository.js"; // 3.5
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { InMemoryTicketRepository } from "./repositories/ticket-repository.js";
import { HybridRetriever } from "./retrieval/hybrid-retriever.js";
import { AgentService } from "./services/agent-service.js";
import { ApprovalService } from "./services/approval-service.js"; // 3.5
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
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
const askService = new AskService(retriever, llm, streamer);

// Agent : les clients des systèmes métier, les outils derrière le registre, puis la boucle.
const crm = await JsonFileCrmClient.load("data/crm/customers.json");
const billing = await JsonFileBillingClient.load("data/billing/invoices.json");
// Les données du kit sont datées du 2026-11-28 : AGENT_TODAY permet de « jouer » à cette date. En production : absent.
const today = () => process.env.AGENT_TODAY ?? new Date().toISOString().slice(0, 10);
// Validation humaine : le MÊME repository pour l'outil (crée les demandes) et le service (les tranche).
const approvals = new PgApprovalRequestRepository(pool); // 3.5
const approvalService = new ApprovalService(approvals, logger); // 3.5
const tools = new ToolRegistry(
  [
    getCustomerAccountTool(crm),
    getInvoicesTool(billing),
    searchKnowledgeTool(retriever),
    computeRefundTool(billing, crm, { today }),
    proposeRefundTool(billing, crm, approvals, { today }), // 3.5
  ],
  { logger },
);
const effort = process.env.AGENT_EFFORT;
const agentService = new AgentService(llm, tools, {
  logger,
  today,
  tenantName: (tenantId) => ({ factura: "Factura", stocky: "Stocky" })[tenantId] ?? tenantId,
  ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
});

const corsOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:5173").split(",").map((o) => o.trim());

const port = Number(process.env.PORT ?? 3000);
const server = createApp({
  approvalService, // 3.5
  ticketService,
  ticketSummaryService,
  ticketSummaryStreamService,
  askService,
  agentService,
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
      void pool.end().then(() => process.exit(0));
    });
  });
}