import type { Request, Response } from "express";
import type { ToolContext } from "../agent/tools/tool.js";
import { sendSse, startSse } from "../http/sse.js";
import { LlmError } from "../llm/llm-error.js";
import { authOf } from "../middlewares/authenticate.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";
import { buildAgentMessage } from "../prompts/agent-message.js";
import type { AgentService } from "../services/agent-service.js";
import type { TicketAttachmentService } from "../services/ticket-attachment-service.js";
import type { TicketService } from "../services/ticket-service.js";

export interface AgentControllerDeps {
  ticketService: TicketService;
  agentService: Pick<AgentService, "stream">; // 6.2c : l'agent, ou l'aiguillage qui l'enveloppe
  ticketAttachmentService?: Pick<TicketAttachmentService, "allFacts">; // 9.2c
  logger: Logger;
}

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
          sendSse(res, event);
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
  };
}