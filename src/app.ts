import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import type { ToolRegistry } from "./agent/tools/tool-registry.js";
import type { TokenVerifier } from "./auth/jwt.js";
import { createAgentController } from "./controllers/agent-controller.js";
import { createAiUsageController } from "./controllers/ai-usage-controller.js";
import { createApprovalController } from "./controllers/approval-controller.js";
import { createAskController } from "./controllers/ask-controller.js";
import { createAuthController } from "./controllers/auth-controller.js";
import { createConversationController } from "./controllers/conversation-controller.js";
import { createFeedbackController } from "./controllers/feedback-controller.js";
import { createKnowledgeController } from "./controllers/knowledge-controller.js";
import { createKnowledgeDocumentController } from "./controllers/knowledge-document-controller.js";
import { createSearchSandboxController } from "./controllers/search-sandbox-controller.js";
import { createMcpController } from "./controllers/mcp-controller.js";
import { createMeController } from "./controllers/me-controller.js";
import { createMemberController } from "./controllers/member-controller.js";
import { createOperatorController } from "./controllers/operator-controller.js";
import { createTicketAttachmentController } from "./controllers/ticket-attachment-controller.js";
import { createTicketIntakeController } from "./controllers/ticket-intake-controller.js";
import { createTicketController } from "./controllers/ticket-controller.js";
import type { SessionCookie } from "./http/session-cookie.js";
import { withBudget } from "./middlewares/ai-budget.js";
import { authenticate } from "./middlewares/authenticate.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { costLimit, memoryRateLimiters, type RateLimiters } from "./middlewares/rate-limit.js";
import { requestContext } from "./middlewares/request-context.js";
import { securityHeaders } from "./middlewares/security-headers.js";
import type { Logger } from "./observability/logger.js";
import { aiUsageRoutes } from "./routes/ai-usage-routes.js";
import { approvalRoutes } from "./routes/approval-routes.js";
import { askRoutes } from "./routes/ask-routes.js";
import { authRoutes } from "./routes/auth-routes.js";
import { conversationRoutes } from "./routes/conversation-routes.js";
import { feedbackRoutes } from "./routes/feedback-routes.js";
import { knowledgeDocumentRoutes } from "./routes/knowledge-document-routes.js";
import { knowledgeRoutes } from "./routes/knowledge-routes.js";
import { searchSandboxRoutes } from "./routes/search-sandbox-routes.js";
import { mcpRoutes } from "./routes/mcp-routes.js";
import { meRoutes } from "./routes/me-routes.js";
import { memberRoutes } from "./routes/member-routes.js";
import { operatorRoutes } from "./routes/operator-routes.js";
import { ticketAttachmentRoutes } from "./routes/ticket-attachment-routes.js";
import { ticketIntakeRoutes } from "./routes/ticket-intake-routes.js";
import { ticketRoutes } from "./routes/ticket-routes.js";
import type { TenantRepository } from "./repositories/tenant-repository.js";
import type { AgentAnswerService } from "./services/agent-answer-service.js"; // 9.5b
import type { AgentService } from "./services/agent-service.js";
import type { AiBudgetService } from "./services/ai-budget-service.js";
import type { AiUsageService } from "./services/ai-usage-service.js";
import type { ApprovalService } from "./services/approval-service.js";
import type { AskService } from "./services/ask-service.js";
import type { ConversationService } from "./services/conversation-service.js";
import type { FeedbackReviewService } from "./services/feedback-review-service.js";
import type { KnowledgeDocumentService } from "./services/knowledge-document-service.js";
import type { KnowledgeSourceService } from "./services/knowledge-source-service.js";
import type { LoginService } from "./services/login-service.js";
import type { MemberService } from "./services/member-service.js";
import type { SearchSandboxService } from "./services/search-sandbox-service.js";
import type { TenantOverviewService } from "./services/tenant-overview-service.js";
import type { TicketAttachmentService } from "./services/ticket-attachment-service.js";
import type { TicketIntakeService } from "./services/ticket-intake-service.js";
import type { TicketService } from "./services/ticket-service.js";
import type { TicketSummaryService } from "./services/ticket-summary-service.js";
import type { TicketSummaryStreamService } from "./services/ticket-summary-stream-service.js";

export interface AppDeps {
  ticketService: TicketService;
  ticketSummaryService: TicketSummaryService;
  ticketSummaryStreamService: TicketSummaryStreamService;
  askService: Pick<AskService, "stream">; // 5.8b : le vrai service, ou celui qui l'enveloppe avec le cache
  followUpAskService?: Pick<AskService, "stream">; // 7.3 : pour une question complétée, donc déjà propre (sans réécriture)
  conversationService?: ConversationService; // 5.9a : l'historique de /ask
  feedbackReviewService?: FeedbackReviewService; // 5.9d-3 : relire les 👎 (admin)
  agentService: Pick<AgentService, "stream">; // 6.2c : l'agent, ou l'aiguillage qui l'enveloppe
  agentAnswerService?: AgentAnswerService; // 9.5b : les réponses de l'agent et leur avis 👍 / 👎
  approvalService: ApprovalService;
  tokenVerifier: TokenVerifier;
  logger: Logger;
  corsOrigins?: string[]; // les fronts autorisés à appeler l'API depuis un navigateur
  // Absent = des compteurs en mémoire (tests, dev) : la limite existe TOUJOURS, c'est le défaut sûr.
  rateLimiters?: RateLimiters;
  aiBudgetService?: Pick<AiBudgetService, "allows">; // 7.5b : le budget mensuel de chaque client. Absent = pas de budget (tests)
  aiUsageService?: Pick<AiUsageService, "currentMonth">; // 7.6 : la consommation du mois (admin)
  // 4.4b : l'extrait d'une source citée. Optionnel : absent, la route n'existe pas (les tests des autres routes n'en ont pas besoin).
  knowledgeSourceService?: KnowledgeSourceService;
  // 5.1d-2 : l'import de documents par les admins. Optionnel, pour la même raison.
  knowledgeDocumentService?: KnowledgeDocumentService;
  searchSandboxService?: SearchSandboxService; // 5.4c-1
  mcpTools?: ToolRegistry; // 6.1b : les outils publiés en MCP. Absent = pas de route /mcp
  login?: { service: LoginService; cookie: SessionCookie }; // 8.2b : la connexion du front. Absent = seulement des jetons (tests)
  tenants?: TenantRepository; // 8.3a : le nom affiché de chaque client. Absent = son identifiant (tests)
  tenantOverviewService?: TenantOverviewService; // 8.3b : les chiffres de tous les clients (équipe DeskMind)
  memberService?: MemberService; // 8.5g : les personnes de chaque client (équipe DeskMind)
  ticketIntakeService?: TicketIntakeService; // 9.1b : créer un ticket
  ticketAttachmentService?: TicketAttachmentService; // 9.2a : les images des tickets
  isReady?: () => Promise<boolean>; // 8.1b : l'API peut-elle travailler ? Absent = toujours prête (tests)
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders()); // 8.4 : en premier, pour que même une erreur parte avec ces en-têtes
  // 8.1b : « peux-tu travailler ? ». Le répartiteur de charge n'envoie personne à une API qui répond 503.
  // Exprès AVANT requestContext : appelée toutes les quelques secondes, elle noierait les logs et les traces.
  app.get("/ready", async (_req, res) => {
    const ready = deps.isReady ? await deps.isReady() : true;
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable" });
  });
  app.use(requestContext(deps.logger)); // toujours en PREMIER, sauf /ready
  app.use(
    cors({
      origin: deps.corsOrigins ?? [], // liste blanche explicite, jamais "*" avec des jetons
      exposedHeaders: ["x-request-id", "Retry-After"], // en-têtes que le JavaScript du front a le DROIT de lire
    }),
  );
  // Taille max d'un corps JSON, écrite EXPLICITEMENT (le défaut d'Express est 100 Ko, et implicite).
  // Nos plus gros corps (une question de 1 000 caractères, une note de 500) tiennent largement dans 32 Ko.
  app.use(express.json({ limit: "32kb" }));
  app.use(cookieParser()); // 8.2b : range les cookies reçus dans req.cookies

  // Le coût de chaque route en points (≈ appels LLM). L'agent peut faire jusqu'à 6 tours : il coûte plus.
  const rateLimit = costLimit(deps.rateLimiters ?? memoryRateLimiters(), deps.logger);
  const limit = deps.aiBudgetService ? withBudget(rateLimit, deps.aiBudgetService) : rateLimit; // 7.5b

  // « Es-tu vivante ? » : ne teste PAS la base. Sinon, une panne de la base ferait redémarrer toutes les API pour rien.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  // 8.2b : se connecter, revenir d'Auth0, se déconnecter. Seules routes, avec /health et /ready, ouvertes sans être connecté.
  if (deps.login) {
    app.use("/auth", authRoutes(createAuthController({ loginService: deps.login.service, sessionCookie: deps.login.cookie, logger: deps.logger })));
  }
  // Toutes les routes du front acceptent un jeton OU une session. /mcp, plus bas, garde les jetons seulement.
  const { login } = deps;
  const authenticated = authenticate(
    deps.tokenVerifier,
    login && { cookie: login.cookie, authenticate: (sessionToken) => login.service.authenticate(sessionToken) },
  );
  // 5.2a : l'utilisateur du jeton et ses droits (pour l'affichage du front).
  app.use("/me", authenticated, meRoutes(createMeController({ tenants: deps.tenants })));
  app.use(
    "/tickets",
    authenticated,
    ticketRoutes(createTicketController(deps), createAgentController(deps), limit),
  );
  // 9.1b : la porte d'entrée des tickets.
  if (deps.ticketIntakeService) {
    app.use("/tickets", authenticated, ticketIntakeRoutes(createTicketIntakeController({ ticketIntakeService: deps.ticketIntakeService })));
  }
  // 9.2a : les images d'un ticket. Joindre passe par rateLimit (pas d'IA). Lire l'image passe par limit : c'est un appel à l'IA (9.2b).
  if (deps.ticketAttachmentService) {
    const ticketAttachmentService = deps.ticketAttachmentService;
    app.use("/tickets", authenticated, ticketAttachmentRoutes(createTicketAttachmentController({ ticketAttachmentService }), rateLimit, limit));
  }
  app.use("/ask", authenticated, askRoutes(createAskController(deps), limit));
  // 7.6 : ce que MON entreprise a dépensé en IA ce mois-ci (admin).
  if (deps.aiUsageService) {
    app.use("/ai-usage", authenticated, aiUsageRoutes(createAiUsageController({ aiUsageService: deps.aiUsageService })));
  }
  // 8.3b : ce que TOUS les clients ont dépensé (équipe DeskMind).
  if (deps.tenantOverviewService) {
    app.use("/operator", authenticated, operatorRoutes(createOperatorController({ tenantOverviewService: deps.tenantOverviewService })));
  }
  // 8.5g : inviter et retirer les personnes d'un client (équipe DeskMind).
  if (deps.memberService) {
    app.use("/operator/tenants", authenticated, memberRoutes(createMemberController({ memberService: deps.memberService })));
  }
  // 5.9c : relire ses conversations.
  if (deps.conversationService) {
    const conversationService = deps.conversationService;
    app.use("/conversations", authenticated, conversationRoutes(createConversationController({ conversationService })));
  }
  // 5.9d-3 : les réponses signalées par 👎 (admin).
  if (deps.feedbackReviewService) {
    const feedbackReviewService = deps.feedbackReviewService;
    app.use("/feedback", authenticated, feedbackRoutes(createFeedbackController({ feedbackReviewService })));
  }
  app.use("/approvals", authenticated, approvalRoutes(createApprovalController(deps)));
  // 5.1d-2 : monté AVANT /knowledge (plus précis d'abord, même si les chemins ne se recouvrent pas).
  if (deps.knowledgeDocumentService) {
    const knowledgeDocumentService = deps.knowledgeDocumentService;
    app.use(
      "/knowledge/documents",
      authenticated,
      knowledgeDocumentRoutes(createKnowledgeDocumentController({ knowledgeDocumentService }), limit),
    );
  }
  // 5.4c-1 : le bac à sable de la recherche (admin). Lui aussi AVANT /knowledge.
  if (deps.searchSandboxService) {
    const searchSandboxService = deps.searchSandboxService;
    app.use(
      "/knowledge/search-sandbox",
      authenticated,
      searchSandboxRoutes(createSearchSandboxController({ searchSandboxService }), limit),
    );
  }
  if (deps.knowledgeSourceService) {
    const knowledgeSourceService = deps.knowledgeSourceService;
    app.use("/knowledge", authenticated, knowledgeRoutes(createKnowledgeController({ knowledgeSourceService })));
  }
  // 6.1b : la porte d'entrée des assistants (Claude, Cursor…). Même jeton et même limite de débit que le reste de l'API.
  if (deps.mcpTools) {
    const mcpTools = deps.mcpTools;
    app.use("/mcp", authenticate(deps.tokenVerifier), mcpRoutes(createMcpController({ mcpTools }), limit));
  }

  app.use(errorHandler(deps.logger)); // toujours en DERNIER
  return app;
}