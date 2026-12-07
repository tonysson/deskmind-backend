import type { Request, Response } from "express";
import { sendSse, startSse } from "../http/sse.js";
import { LlmError } from "../llm/llm-error.js";
import { authOf } from "../middlewares/authenticate.js";
import type { TicketService } from "../services/ticket-service.js";
import type { TicketSummaryService } from "../services/ticket-summary-service.js";
import type { TicketSummaryStreamService } from "../services/ticket-summary-stream-service.js";

export interface TicketControllerDeps {
  ticketService: TicketService;
  ticketSummaryService: TicketSummaryService;
  ticketSummaryStreamService: TicketSummaryStreamService;
}

export function createTicketController(deps: TicketControllerDeps) {
  return {
    list: async (_req: Request, res: Response) => {
      res.json(await deps.ticketService.list(authOf(res).tenantId));
    },
    get: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await deps.ticketService.get(authOf(res).tenantId, req.params.id));
    },
    summary: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await deps.ticketSummaryService.summarize(authOf(res).tenantId, req.params.id));
    },
    summaryStream: async (req: Request<{ id: string }>, res: Response) => {
      // Si l'utilisateur ferme la page, on coupe l'appel au LLM : on ne paie pas des tokens que personne ne lira.
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });

      // Les droits sont vérifiés ICI, avant d'ouvrir le flux : un 404 reste un vrai 404.
      const events = await deps.ticketSummaryStreamService.open(authOf(res).tenantId, req.params.id, abort.signal);

      startSse(res);
      try {
        for await (const event of events) sendSse(res, event);
      } catch (error) {
        // Le statut 200 est DÉJÀ parti : une erreur devient un événement. Le détail est déjà dans les logs (llm.call).
        if (!(error instanceof LlmError && error.kind === "aborted")) {
          sendSse(res, { type: "error", message: "L'assistant IA est momentanément indisponible. Réessayez dans un instant." });
        }
      } finally {
        res.end();
      }
    },
  };
}