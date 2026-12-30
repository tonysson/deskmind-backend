import type { Request, Response } from "express";
import { z } from "zod";
import type { ToolContext } from "../agent/tools/tool.js";
import { ValidationError } from "../errors.js";
import { sendSse, startSse } from "../http/sse.js";
import { LlmError } from "../llm/llm-error.js";
import { authOf } from "../middlewares/authenticate.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";
import { buildAgentMessage } from "../prompts/agent-message.js";
import type { AgentAnswerService } from "../services/agent-answer-service.js";
import type { AgentService } from "../services/agent-service.js";
import type { TicketAttachmentService } from "../services/ticket-attachment-service.js";
import type { TicketService } from "../services/ticket-service.js";

export interface AgentControllerDeps {
  ticketService: TicketService;
  agentService: Pick<AgentService, "stream">; // 6.2c : l'agent, ou l'aiguillage qui l'enveloppe
  ticketAttachmentService?: Pick<TicketAttachmentService, "allFacts">; // 9.2c
  agentAnswerService?: AgentAnswerService; // 9.5b : absent = on ne garde pas les réponses (tests)
  logger: Logger;
}

// 9.5b : 👍, ou 👎 avec ce qui manque si on veut le dire.
const ratingBody = z.discriminatedUnion("rating", [
  z.strictObject({ rating: z.literal("up") }),
  z.strictObject({ rating: z.literal("down"), comment: z.string().trim().max(500).optional() }),
]);

// 9.5c-3 : ?limit=10&after=…
const flaggedQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
  after: z.string().max(500).optional(),
});

export function createAgentController(deps: AgentControllerDeps) {
  return {
    // POST /tickets/:id/assist : l'agent travaille sur le ticket et raconte chaque étape en SSE.
    assist: async (req: Request<{ id: string }>, res: Response) => {
      const auth = authOf(res);
      // Le ticket est lu AVANT d'ouvrir le flux : un ticket d'un autre tenant donne un vrai 404.
      const ticket = await deps.ticketService.get(auth.tenantId, req.params.id);

      // LE point clé : le contexte des outils vient du JETON (qui) et du TICKET (sur quel client). Rien du body.
      const ctx: ToolContext = {
        tenantId: auth.tenantId,
        userId: auth.userId,
        role: auth.role,
        ticketId: ticket.id,
        ...(ticket.customerId ? { customerId: ticket.customerId } : {}),
      };

      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });

      startSse(res);
      try {
        const captures = (await deps.ticketAttachmentService?.allFacts(auth, ticket.id)) ?? []; // 9.2c
        const input = { message: buildAgentMessage(ticket, captures), hasCaptures: captures.length > 0, ctx };
        for await (const event of deps.agentService.stream(input, abort.signal)) {
          // 9.5b : la réponse finale est enregistrée AVANT de partir. Son identifiant permettra de la noter.
          const answerId = event.type === "done" && event.answer ? await deps.agentAnswerService?.record(auth, ticket.id, event.answer) : null;
          sendSse(res, answerId ? { ...event, answerId } : event);
        }
      } catch (error) {
        if (!(error instanceof LlmError && error.kind === "aborted")) {
          deps.logger.error({ event: "agent.error", ...currentContext(), ticketId: ticket.id, err: error }, "l'agent a échoué");
          sendSse(res, { type: "error", message: "L'assistant IA est momentanément indisponible. Réessayez dans un instant." });
        }
      } finally {
        res.end();
      }
    },

    // 9.5b-5 : GET /tickets/:id/answers/latest. Pas encore de réponse → null.
    latestAnswer: async (req: Request<{ id: string }>, res: Response) => {
      res.json((await deps.agentAnswerService?.latest(authOf(res), req.params.id)) ?? null);
    },

    // 9.5c : GET /tickets/answers/quality
    weeklyQuality: async (_req: Request, res: Response) => {
      res.json((await deps.agentAnswerService?.weeklyQuality(authOf(res))) ?? []);
    },

    // 9.5c-3 : GET /tickets/answers/flagged
    flaggedAnswers: async (req: Request, res: Response) => {
      const query = flaggedQuery.safeParse(req.query);
      if (!query.success) throw new ValidationError("paramètres de liste invalides (limit 1-50)");
      res.json((await deps.agentAnswerService?.flagged(authOf(res), query.data)) ?? { items: [], nextCursor: null });
    },

    // 9.5b : PUT /tickets/:id/answers/:answerId/rating
    rate: async (req: Request<{ id: string; answerId: string }>, res: Response) => {
      const body = ratingBody.safeParse(req.body);
      const answerId = z.uuid().safeParse(req.params.answerId);
      if (!body.success || !answerId.success) throw new ValidationError("Avis invalide");
      await deps.agentAnswerService?.rate(authOf(res), req.params.id, answerId.data, body.data);
      res.status(204).end();
    },
  };
}