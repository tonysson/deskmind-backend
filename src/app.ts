import cors from "cors";
import express from "express";
import type { TokenVerifier } from "./auth/jwt.js";
import { createAgentController } from "./controllers/agent-controller.js";
import { createApprovalController } from "./controllers/approval-controller.js";
import { createAskController } from "./controllers/ask-controller.js";
import { createTicketController } from "./controllers/ticket-controller.js";
import { authenticate } from "./middlewares/authenticate.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { costLimit, memoryRateLimiters, type RateLimiters } from "./middlewares/rate-limit.js";
import { requestContext } from "./middlewares/request-context.js";
import type { Logger } from "./observability/logger.js";
import { approvalRoutes } from "./routes/approval-routes.js";
import { askRoutes } from "./routes/ask-routes.js";
import { ticketRoutes } from "./routes/ticket-routes.js";
import type { AgentService } from "./services/agent-service.js";
import type { ApprovalService } from "./services/approval-service.js";
import type { AskService } from "./services/ask-service.js";
import type { TicketService } from "./services/ticket-service.js";
import type { TicketSummaryService } from "./services/ticket-summary-service.js";
import type { TicketSummaryStreamService } from "./services/ticket-summary-stream-service.js";

export interface AppDeps {
  ticketService: TicketService;
  ticketSummaryService: TicketSummaryService;
  ticketSummaryStreamService: TicketSummaryStreamService;
  askService: AskService;
  agentService: AgentService;
  approvalService: ApprovalService;
  tokenVerifier: TokenVerifier;
  logger: Logger;
  corsOrigins?: string[]; // les fronts autorisés à appeler l'API depuis un navigateur
  // Absent = des compteurs en mémoire (tests, dev) : la limite existe TOUJOURS, c'est le défaut sûr.
  rateLimiters?: RateLimiters;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(requestContext(deps.logger)); // toujours en PREMIER
  app.use(
    cors({
      origin: deps.corsOrigins ?? [], 
      exposedHeaders: ["x-request-id"], // pour que le front puisse lire cet en-tête
    }),
  );
 
  app.use(express.json({ limit: "32kb" }));

  // Le coût de chaque route en points (≈ appels LLM). L'agent peut faire jusqu'à 6 tours : il coûte plus.
  const limit = costLimit(deps.rateLimiters ?? memoryRateLimiters(), deps.logger);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use(
    "/tickets",
    authenticate(deps.tokenVerifier),
    ticketRoutes(createTicketController(deps), createAgentController(deps), limit),
  );
  app.use("/ask", authenticate(deps.tokenVerifier), askRoutes(createAskController(deps), limit));
  app.use("/approvals", authenticate(deps.tokenVerifier), approvalRoutes(createApprovalController(deps)));

  app.use(errorHandler(deps.logger)); // toujours en DERNIER
  return app;
}