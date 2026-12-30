import { CohereClientV2 } from "cohere-ai";
import OpenAI from "openai";
import { PgBoss } from "pg-boss";
import { computeRefundTool } from "./agent/tools/compute-refund.js";
import { forTicket } from "./agent/tools/for-ticket.js";
import { getCustomerAccountTool } from "./agent/tools/get-customer-account.js";
import { getInvoicesTool } from "./agent/tools/get-invoices.js";
import { getRefundRequestsTool } from "./agent/tools/get-refund-requests.js";
import { proposeRefundTool } from "./agent/tools/propose-refund.js";
import { searchKnowledgeTool } from "./agent/tools/search-knowledge.js";
import { searchResolvedTicketsTool } from "./agent/tools/search-resolved-tickets.js";
import { ToolRegistry } from "./agent/tools/tool-registry.js";
import { createApp } from "./app.js";
import { JwtTokenVerifier } from "./auth/jwt.js";
import { JsonFileBillingClient } from "./clients/billing-client.js";
import { JsonFileCrmClient } from "./clients/crm-client.js";
import { appName } from "./config.js";
import { createPool, databaseUrlFromEnv } from "./db/pool.js";
import { OpenAiEmbeddingProvider } from "./embeddings/openai-embedding-provider.js";
import { OidcIdentityProvider } from "./clients/identity-provider.js";
import { SessionCookie } from "./http/session-cookie.js";
import { PgBossIndexingQueue } from "./jobs/indexing-queue.js";
import { createLlm } from "./llm/create-llm-provider.js";
import { postgresRateLimiters, rateLimitConfigFromEnv } from "./middlewares/rate-limit.js";
import { LlmCallLogger } from "./observability/llm-call-logger.js";
import { createLogger } from "./observability/logger.js";
import { currentContext } from "./observability/request-context.js";
import { RERANK_USD_PER_UNIT, TenantCostTracker } from "./observability/tenant-cost-tracker.js";
import { startTracing } from "./observability/tracing.js";
import { PgAiBudgetRepository } from "./repositories/ai-budget-repository.js";
import { PgAiCostRepository } from "./repositories/ai-cost-repository.js";
import { ASK_SYSTEM } from "./prompts/ask.js";
import { REWRITE_QUERY_SYSTEM } from "./prompts/rewrite-query.js";
import { PgAnswerCacheRepository } from "./repositories/answer-cache-repository.js";
import { PgApprovalRequestRepository } from "./repositories/approval-request-repository.js";
import { PgConversationRepository } from "./repositories/conversation-repository.js";
import { PgFeedbackRepository } from "./repositories/feedback-repository.js";
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "./repositories/knowledge-document-repository.js";
import { PgKnowledgeVersionRepository } from "./repositories/knowledge-version-repository.js";
import { PgMemberRepository } from "./repositories/member-repository.js";
import { PgSessionRepository } from "./repositories/session-repository.js";
import { PgTenantRepository } from "./repositories/tenant-repository.js";
import { PgUserRepository } from "./repositories/user-repository.js";
import { LoginService } from "./services/login-service.js";
import { KnowledgeDocumentService } from "./services/knowledge-document-service.js";
import { KnowledgeSourceService } from "./services/knowledge-source-service.js";
import { SearchSandboxService } from "./services/search-sandbox-service.js";
import { PgTicketMemoryRepository } from "./repositories/ticket-memory-repository.js";
import { PgTicketRepository } from "./repositories/ticket-repository.js";
import { HybridRetriever } from "./retrieval/hybrid-retriever.js";
import { CohereReranker } from "./retrieval/cohere-reranker.js";
import { QueryRewriter } from "./retrieval/query-rewriter.js";
import { type RerankInfo, RerankingRetriever } from "./retrieval/reranking-retriever.js";
import type { Retriever } from "./retrieval/retriever.js";
import { RewritingRetriever } from "./retrieval/rewriting-retriever.js";
import { PgAgentAnswerRepository } from "./repositories/agent-answer-repository.js"; // 9.5b
import { AgentAnswerService } from "./services/agent-answer-service.js"; // 9.5b
import { AgentService } from "./services/agent-service.js";
import { AiBudgetService } from "./services/ai-budget-service.js";
import { AiUsageService } from "./services/ai-usage-service.js";
import { ApprovalService } from "./services/approval-service.js";
import { AskService } from "./services/ask-service.js";
import { type CachedAnswer, CachedAskService } from "./services/cached-ask-service.js";
import { ConversationService } from "./services/conversation-service.js";
import { DoubleChargeWorkflow } from "./services/double-charge-workflow.js";
import { DraftVerifier } from "./services/draft-verifier.js";
import { FeedbackReviewService } from "./services/feedback-review-service.js";
import { RoutedAgentService } from "./services/routed-agent-service.js";
import { StandaloneQuestionWriter } from "./services/standalone-question-writer.js";
import { MemberService } from "./services/member-service.js";
import { TenantOverviewService } from "./services/tenant-overview-service.js";
import { PgTicketAttachmentRepository } from "./repositories/ticket-attachment-repository.js";
import { ImageReader } from "./services/image-reader.js";
import { TicketAttachmentService } from "./services/ticket-attachment-service.js";
import { TicketIntakeService } from "./services/ticket-intake-service.js";
import { TicketMemoryService } from "./services/ticket-memory-service.js";
import { TicketService } from "./services/ticket-service.js";
import { TicketSummaryService } from "./services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "./services/ticket-summary-stream-service.js";
import { TicketTriager } from "./services/ticket-triager.js";

// Racine de composition : le SEUL endroit qui choisit les implémentations.
const logger = createLogger(process.env);
const stopTracing = startTracing(process.env); // 5.10a : éteint si OTEL_EXPORTER_OTLP_ENDPOINT est absent
// Fail fast : sans DATABASE_URL, le serveur refuse de démarrer (message clair tout de suite).
// UN pool PostgreSQL pour toute l'application. 8.1b : une connexion perdue est notée, elle n'arrête plus le serveur.
const pool = createPool(databaseUrlFromEnv(), (err) => logger.error({ event: "db.connection_lost", reason: err.message }, "connexion à la base perdue"));
// 7.5a : chaque appel LLM va à DEUX endroits : la ligne llm.call dans les logs, et le compte du client en base.
const llmCallLogger = new LlmCallLogger(logger);
const aiCosts = new PgAiCostRepository(pool);
const aiBudgets = new PgAiBudgetRepository(pool);
const tenantCosts = new TenantCostTracker(aiCosts, logger);
const { llm, streamer } = createLlm(process.env, {
  record: (entry) => {
    llmCallLogger.record(entry);
    if (entry.ok) tenantCosts.track("llm", entry.costUsd);
  },
});

const tokenVerifier = new JwtTokenVerifier(process.env.JWT_SECRET ?? "");

// 8.2b : la connexion du front. Fail fast : une variable manquante arrête le démarrage, avec son nom.
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} manquante : ajoute-la dans le fichier .env`);
  return value;
};
const sessionCookie = new SessionCookie(required("APP_URL"));
const loginService = new LoginService(
  new OidcIdentityProvider({
    issuer: required("OIDC_ISSUER"),
    clientId: required("OIDC_CLIENT_ID"),
    clientSecret: required("OIDC_CLIENT_SECRET"),
    callbackUrl: `${sessionCookie.origin}/api/auth/callback`,
    afterLogoutUrl: sessionCookie.origin,
  }),
  new PgUserRepository(pool),
  new PgSessionRepository(pool),
  logger,
);

const ticketRepository = new PgTicketRepository(pool);
const ticketService = new TicketService(ticketRepository);
const ticketSummaryService = new TicketSummaryService(ticketService, llm);
const ticketSummaryStreamService = new TicketSummaryStreamService(ticketService, streamer);

// RAG : la recherche hybride, puis le service de questions. Fail fast aussi sans OPENAI_API_KEY.
const chunks = new PgKnowledgeChunkRepository(pool); // UN repository : la recherche ET l'extrait des sources (4.4b)
const embeddings = new OpenAiEmbeddingProvider(new OpenAI()); // 5.4c-1 : partagé par /ask et le bac à sable
const retriever = new HybridRetriever(chunks, embeddings);
// 5.8b : retient, pour la requête EN COURS, qu'une étape s'est repliée. Le cache ne gardera pas cette réponse.
const markDegraded = () => {
  const context = currentContext();
  if (context) context.degraded = true;
};
// 5.6c : /ask reçoit de vrais messages de clients → on réécrit la question AVANT de chercher (mode hybrid-rewrite, choisi
// d'après l'éval 5.6b). L'agent, lui, garde l'hybride seul : c'est déjà le LLM qui écrit ses requêtes de recherche.
const rewritingRetriever = new RewritingRetriever(retriever, new QueryRewriter(llm), {
  includeOriginal: false,
  // Des MÉTADONNÉES seulement, comme kb.ask : pas les requêtes (elles viennent de la question du client).
  // Le coût et l'erreur éventuelle sont déjà dans la ligne llm.call (operation kb.rewrite_query), même requestId.
  onRewrite: (info) => {
    if (info.fallback) markDegraded(); // 5.8b
    logger.info(
      { event: "kb.rewrite", ...currentContext(), queries: info.queries.length, fallback: info.fallback, rewriteMs: info.rewriteMs },
      info.fallback ? "réécriture en échec : recherche avec la question brute" : "question réécrite",
    );
  },
});
// 5.7c : le reranker enveloppe la réécriture (mode hybrid-rewrite-rerank, choisi d'après l'éval 5.7b) : 20 candidats → 5.
// Fail fast, comme OpenAI : sans COHERE_API_KEY, le serveur refuse de démarrer.
if (!process.env.COHERE_API_KEY) throw new Error("COHERE_API_KEY manquante : ajoute-la dans le fichier .env");
const reranker = new CohereReranker(new CohereClientV2({ token: process.env.COHERE_API_KEY }), {
  model: process.env.COHERE_RERANK_MODEL,
});
// Pas d'appel LLM ici : ce log est la SEULE trace du reranking (durée, unités, et la cause d'un repli).
const onRerank = (info: RerankInfo) => {
  if (info.fallback) markDegraded(); // 5.8b
  else tenantCosts.track("rerank", (info.searchUnits ?? 1) * RERANK_USD_PER_UNIT); // 7.5a : le plus gros coût d'une question
  const line = { event: "kb.rerank", ...currentContext(), ...info };
  if (info.fallback) logger.warn(line, "reranking en échec : ordre de la recherche gardé");
  else logger.info(line, "chunks reclassés");
};
const askRetriever = new RerankingRetriever(rewritingRetriever, reranker, { onRerank });
// 7.3 : pour une question de suivi déjà complétée, le même chemin SANS la réécriture (mode hybrid-rerank).
// Éval 5.7b, questions propres : Recall@5 identique (1,000), MRR 0,972 contre 0,975. Et environ 0,9 s de moins.
const followUpRetriever = new RerankingRetriever(retriever, reranker, { onRerank });
const knowledgeSourceService = new KnowledgeSourceService(chunks);
// 5.8b : le cache des réponses ENVELOPPE le service. ASK_CACHE_TTL_HOURS=0 le coupe (pour mesurer sans lui, par exemple).
const cacheTtlHours = Number(process.env.ASK_CACHE_TTL_HOURS ?? 24);
if (!(cacheTtlHours >= 0)) throw new Error("ASK_CACHE_TTL_HOURS doit être un nombre positif, ou 0 pour couper le cache");
// 7.3 : une fonction, car il y a maintenant DEUX services. Le mode de recherche est dans la clé : leurs réponses ne se mélangent pas.
const createAskService = (searchWith: Retriever) => {
  const uncached = new AskService(searchWith, llm, streamer);
  return cacheTtlHours === 0
    ? uncached
    : new CachedAskService(uncached, new PgAnswerCacheRepository<CachedAnswer>(pool), new PgKnowledgeVersionRepository(pool), {
        // Tout ce qui fabrique la réponse. Le TEXTE des prompts est dedans : en modifier un change la clé, sans rien à penser.
        // Le reste (découpage des messages, nombre de chunks) n'y est pas : augmente « v2 » si tu y touches.
        pipeline: JSON.stringify([
          "v2", llm.name, process.env.ANTHROPIC_MODEL ?? "défaut", searchWith.mode, reranker.model, ASK_SYSTEM, REWRITE_QUERY_SYSTEM,
        ]),
        ttlSeconds: cacheTtlHours * 3600,
        isDegraded: () => currentContext()?.degraded === true,
        logger,
      });
};
const askService = createAskService(askRetriever);
const followUpAskService = createAskService(followUpRetriever);
const searchSandboxService = new SearchSandboxService(chunks, embeddings); // 5.4c-1 : mêmes chunks, même modèle que /ask

// 5.1d-2 : l'import de documents. L'API est un PRODUCTEUR : elle dépose les tâches, le worker (autre processus) les traite.
// schedule: false : seul le worker déclenche les tâches planifiées. Sinon, worker éteint, l'API les empilerait dans la file.
const boss = new PgBoss({ connectionString: databaseUrlFromEnv(), max: 2, schedule: false });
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
    getRefundRequestsTool(approvals), // 9.2d
    searchResolvedTicketsTool(new TicketMemoryService(new PgTicketMemoryRepository(pool), embeddings)), // 9.3b
  ],
  { logger },
);
// 6.1b : ce qu'on publie en MCP, dans une liste À PART : ajouter un outil à l'agent ne l'ouvre pas aux assistants extérieurs.
// 6.1c : les outils d'un client sont enveloppés par forTicket. L'appelant donne un ticket, jamais un client.
const mcpTools = new ToolRegistry(
  [
    searchKnowledgeTool(retriever),
    forTicket(getCustomerAccountTool(crm), ticketService),
    forTicket(getInvoicesTool(billing), ticketService),
    // 6.1d : le seul outil qui ÉCRIT est proposeRefund, et il ne crée qu'une demande. Aucun outil d'approbation ici, et c'est voulu :
    // sinon, l'assistant pourrait valider lui-même ce qu'il a proposé.
    forTicket(computeRefundTool(billing, crm, { today }), ticketService),
    forTicket(proposeRefundTool(billing, crm, approvals, { today }), ticketService),
  ],
  { logger },
);
const effort = process.env.AGENT_EFFORT;
const tenants = new PgTenantRepository(pool); // 8.3a : remplace la liste écrite ici à la main
const tenantName = (tenantId: string) => tenants.nameOf(tenantId);
const agentService = new AgentService(llm, tools, {
  logger,
  streamer, // 4.5b : la réponse de l'agent s'écrit au fil de l'eau
  today,
  tenantName,
  // 9.4a-3 : le relecteur. Le faux LLM ne sait pas relire, donc pas de relecteur avec lui.
  ...(llm.name === "fake" ? {} : { verifier: new DraftVerifier(llm) }),
  ...(effort === "low" || effort === "medium" || effort === "high" ? { effort } : {}),
});
// 6.2c : le tri décide qui traite le ticket. Un double prélèvement seul → le workflow. Tout le reste → l'agent.
const routedAgentService = new RoutedAgentService({
  agent: agentService,
  tickets: ticketService,
  triager: new TicketTriager(llm),
  doubleCharge: new DoubleChargeWorkflow({ billing, crm, tools, llm, logger, today, tenantName }),
  logger,
});

const corsOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:5173").split(",").map((o) => o.trim());

const port = Number(process.env.PORT ?? 3000);
const server = createApp({
  approvalService,
  ticketService,
  ticketSummaryService,
  ticketSummaryStreamService,
  askService,
  followUpAskService, // 7.3
  conversationService: new ConversationService(new PgConversationRepository(pool), logger, new StandaloneQuestionWriter(llm)), // 5.9a, 5.9b
  feedbackReviewService: new FeedbackReviewService(new PgFeedbackRepository(pool)), // 5.9d-3
  agentService: routedAgentService, // 6.2c
  agentAnswerService: new AgentAnswerService(new PgAgentAnswerRepository(pool), logger), // 9.5b
  knowledgeSourceService,
  knowledgeDocumentService,
  searchSandboxService,
  mcpTools, // 6.1b
  tokenVerifier,
  logger,
  corsOrigins,
  // Les compteurs dans PostgreSQL : la limite tient même avec plusieurs serveurs (3.7e-2).
  rateLimiters: postgresRateLimiters(pool, rateLimitConfigFromEnv(process.env)),
  aiBudgetService: new AiBudgetService(aiBudgets, logger), // 7.5b
  aiUsageService: new AiUsageService(aiCosts, aiBudgets), // 7.6
  login: { service: loginService, cookie: sessionCookie }, // 8.2b
  tenants, // 8.3a
  tenantOverviewService: new TenantOverviewService(tenants), // 8.3b
  memberService: new MemberService(new PgMemberRepository(pool), logger), // 8.5g
  ticketIntakeService: new TicketIntakeService(ticketRepository, crm, logger), // 9.1b
  ticketAttachmentService: new TicketAttachmentService(ticketService, new PgTicketAttachmentRepository(pool), new ImageReader(llm)), // 9.2a, 9.2b
  isReady: () => pool.query("SELECT 1").then(() => true, () => false), // 8.1b : la base répond-elle ?
}).listen(
  port,
  () => {
    logger.info({ port, llm: llm.name, retrieval: askRetriever.mode }, `${appName} démarré`);
  },
);
// 8.5d : le répartiteur de charge réutilise ses connexions pendant 60 s. Si Node les fermait avant (5 s par défaut), certaines
// requêtes partiraient sur une connexion morte : des erreurs 502 au hasard. C'est donc à nous d'attendre plus longtemps que lui.
server.keepAliveTimeout = 65_000;

// Arrêt propre (Ctrl+C, ou un déploiement qui remplace le conteneur) : on finit les requêtes en cours, puis on rend les connexions.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "arrêt demandé");
    server.close(() => {
      void boss
        .stop({ graceful: false }) // l'API ne traite aucune tâche : rien à attendre
        .then(() => pool.end())
        .then(() => stopTracing()) // 5.10a : envoie les derniers spans
        .catch((err) => logger.error({ event: "shutdown.error", err }, "arrêt incomplet")) // Jaeger éteint : on s'arrête quand même
        .then(() => process.exit(0));
    });
  });
}