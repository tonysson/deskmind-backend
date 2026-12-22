import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { sendSse, startSse } from "../http/sse.js";
import { LlmError } from "../llm/llm-error.js";
import { authOf } from "../middlewares/authenticate.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";
import { knowledgeFilterFor } from "../policies/knowledge-access.js";
import type { AskService } from "../services/ask-service.js";

export interface AskControllerDeps {
  askService: Pick<AskService, "stream">; // 5.8b : le vrai service, ou celui qui l'enveloppe avec le cache
  logger: Logger;
}

// Le corps attendu. Tout ce qui vient du navigateur est validé AVANT d'ouvrir le flux.
const askBody = z.object({
  question: z.string().trim().min(3, "question trop courte").max(1000, "question trop longue (1000 caractères max)"),
  scope: z.enum(["all", "public"]).default("all"),
});

export function createAskController(deps: AskControllerDeps) {
  return {
    ask: async (req: Request, res: Response) => {
      const parsed = askBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error)); // un vrai 400, pas un flux
      const { question, scope } = parsed.data;
      const filter = knowledgeFilterFor(authOf(res), scope);

      // L'utilisateur ferme la page : on coupe, et on ne paie pas des tokens que personne ne lira.
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });

      startSse(res);
      try {
        for await (const event of deps.askService.stream(question, filter, abort.signal)) {
          sendSse(res, event);
          if (event.type === "done") {
            // Une ligne par question : de quoi suivre qualité ET latence en production.
            // PAS la question elle-même : elle peut contenir des données personnelles.
            deps.logger.info(
              {
                event: "kb.ask",
                ...currentContext(),
                scope,
                answered: event.answered,
                cached: event.cached ?? false, // 5.8b : le taux de réponses resservies se calcule avec ce champ
                citations: event.citations.length,
                outputFlags: event.outputFlags, // 3.7d : une alerte à surveiller (le modèle a été manipulé ?)
                redactions: event.redactions, // 3.7e : les TYPES masqués (jamais les valeurs)
                model: event.model,
                retrievalMs: Math.round(event.timings.retrievalMs),
                llmMs: Math.round(event.timings.llmMs),
                firstTokenMs: event.timings.firstTokenMs === undefined ? undefined : Math.round(event.timings.firstTokenMs),
              },
              "question traitée",
            );
          }
        }
      } catch (error) {
        // Le 200 est DÉJÀ parti : l'erreur devient un événement. Le détail va dans les logs, pas au navigateur.
        if (!(error instanceof LlmError && error.kind === "aborted")) {
          deps.logger.error({ event: "kb.ask.error", ...currentContext(), err: error }, "la question a échoué");
          sendSse(res, { type: "error", message: "L'assistant IA est momentanément indisponible. Réessayez dans un instant." });
        }
      } finally {
        res.end();
      }
    },
  };
}