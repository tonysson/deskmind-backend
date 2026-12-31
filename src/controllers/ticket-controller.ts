import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { sendSse, startSse } from "../http/sse.js";
import { LlmError } from "../llm/llm-error.js";
import { authOf } from "../middlewares/authenticate.js";
import { TICKET_FILTERS } from "../repositories/ticket-repository.js";
import type { TicketService } from "../services/ticket-service.js";
import type { TicketSummaryService } from "../services/ticket-summary-service.js";
import type { TicketSummaryStreamService } from "../services/ticket-summary-stream-service.js";

export interface TicketControllerDeps {
  ticketService: TicketService;
  ticketSummaryService: TicketSummaryService;
  ticketSummaryStreamService: TicketSummaryStreamService;
}

// ?status=open&page=2&limit=7 : tout est borné, comme dans toutes les listes.
const listQuery = z.object({
  status: z.enum(TICKET_FILTERS).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// 9.1c : au moins une vraie phrase. « ok » ou « fait » n'apprendrait rien à l'agent.
const closeBody = z.strictObject({ resolution: z.string().trim().min(20).max(2_000) });

export function createTicketController(deps: TicketControllerDeps) {
  return {
    list: async (req: Request, res: Response) => {
      const parsed = listQuery.safeParse(req.query);
      if (!parsed.success) throw new ValidationError("paramètres de liste invalides (status open, closed ou all ; limit 1-100)");
      const { status, page, limit } = parsed.data;
      res.json(await deps.ticketService.list(authOf(res).tenantId, { filter: status, page, limit }));
    },
    get: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await deps.ticketService.get(authOf(res).tenantId, req.params.id));
    },
    // 9.1c
    close: async (req: Request<{ id: string }>, res: Response) => {
      const parsed = closeBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError("La solution doit faire entre 20 et 2 000 caractères");
      res.json(await deps.ticketService.close(authOf(res), req.params.id, parsed.data.resolution));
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