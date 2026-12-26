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
import type { ConversationService } from "../services/conversation-service.js";

export interface AskControllerDeps {
  askService: Pick<AskService, "stream">; // 5.8b : le vrai service, ou celui qui l'enveloppe avec le cache
  // 7.3 : la même chose SANS la réécriture, pour une question déjà complétée par le LLM. Absent = askService pour tout.
  followUpAskService?: Pick<AskService, "stream">;
  conversationService?: ConversationService; // 5.9a : absent (certains tests) = pas d'historique
  logger: Logger;
}

// Le corps attendu. Tout ce qui vient du navigateur est validé AVANT d'ouvrir le flux.
const askBody = z.object({
  question: z.string().trim().min(3, "question trop courte").max(1000, "question trop longue (1000 caractères max)"),
  scope: z.enum(["all", "public"]).default("all"),
  conversationId: z.uuid("conversationId invalide").optional(), // 5.9a : absent = nouvelle conversation
});

export function createAskController(deps: AskControllerDeps) {
  return {
    ask: async (req: Request, res: Response) => {
      const parsed = askBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error)); // un vrai 400, pas un flux
      const { question, scope, conversationId } = parsed.data;
      const auth = authOf(res);
      const filter = knowledgeFilterFor(auth, scope);
      // 5.9a : AVANT d'ouvrir le flux, pour renvoyer un vrai 404, et avant de payer quoi que ce soit.
      if (conversationId) await deps.conversationService?.requireOwn(auth, conversationId);

      // L'utilisateur ferme la page : on coupe, et on ne paie pas des tokens que personne ne lira.
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });

      startSse(res);
      try {
        // 5.9b : une question de suivi est d'abord complétée avec la conversation. Tout le reste (recherche, cache,
        // réponse) travaille sur la question complète, sans savoir qu'il y a eu une conversation.
        let asked = question;
        if (conversationId && deps.conversationService) {
          sendSse(res, { type: "status", status: "searching" }); // un appel LLM ≈ 1 s : l'écran ne doit pas rester muet
          asked = await deps.conversationService.standaloneQuestion(conversationId, question, scope);
        }
        const understoodAs = asked === question ? undefined : asked;
        // 7.3 : complétée = écrite par le LLM, donc déjà propre : la réécrire ne servirait qu'à attendre 1 s de plus.
        // Recopiée telle quelle (« merci ! », un nouveau sujet) = les mots du client : chemin habituel.
        const askService = understoodAs === undefined ? deps.askService : (deps.followUpAskService ?? deps.askService);

        for await (const event of askService.stream(asked, filter, abort.signal)) {
          if (event.type !== "done") {
            sendSse(res, event);
          } else {
            // 5.9a : on range l'échange AVANT le done, pour que le front reçoive l'id de la conversation avec lui.
            // Le texte est déjà à l'écran : ces quelques millisecondes ne se voient pas.
            const saved = await deps.conversationService?.record(auth, { conversationId, question, scope, understoodAs }, event);
            // understoodAs : l'écran pourra montrer « compris comme : … ». L'utilisateur voit si on l'a mal compris.
            sendSse(res, { ...event, ...saved, understoodAs });
            // Une ligne par question : de quoi suivre qualité ET latence en production.
            // PAS la question elle-même : elle peut contenir des données personnelles.
            deps.logger.info(
              {
                event: "kb.ask",
                ...currentContext(),
                scope,
                answered: event.answered,
                followUp: understoodAs !== undefined, // 5.9b : la question a été complétée avec la conversation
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