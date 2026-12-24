import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import { FEEDBACK_REASONS } from "../repositories/conversation-repository.js";
import type { ConversationService } from "../services/conversation-service.js";

// Un seul sens (« Charger la suite ») : pas de « before » ici, contrairement aux validations et aux documents.
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  after: z.string().max(500).optional(),
});
const conversationId = z.uuid("identifiant de conversation invalide");
const exchangeRef = z.object({ conversationId, exchangeId: z.uuid("identifiant de réponse invalide") });

// 5.9d : la raison et le commentaire sont facultatifs. Un clic doit suffire, sinon personne ne note.
const feedbackBody = z.discriminatedUnion("rating", [
  z.strictObject({ rating: z.literal("up") }),
  z.strictObject({
    rating: z.literal("down"),
    reason: z.enum(FEEDBACK_REASONS).optional(),
    comment: z.string().trim().max(500).optional(),
  }),
]);
type ExchangeParams = { id: string; exchangeId: string };
const refOf = (req: Request<ExchangeParams>) =>
  parse(exchangeRef, { conversationId: req.params.id, exchangeId: req.params.exchangeId });

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
  return parsed.data;
}

// 5.9c : MES conversations. Aucun paramètre ne dit « de qui » : c'est toujours le jeton.
export function createConversationController(deps: { conversationService: ConversationService }) {
  return {
    list: async (req: Request, res: Response) => {
      res.json(await deps.conversationService.list(authOf(res), parse(pageQuery, req.query)));
    },
    exchanges: async (req: Request<{ id: string }>, res: Response) => {
      const id = parse(conversationId, req.params.id);
      res.json(await deps.conversationService.exchanges(authOf(res), id, parse(pageQuery, req.query)));
    },
    // 5.9c-4 : 204 = c'est fait, il n'y a rien à renvoyer.
    remove: async (req: Request<{ id: string }>, res: Response) => {
      await deps.conversationService.remove(authOf(res), parse(conversationId, req.params.id));
      res.status(204).end();
    },
    // 5.9d
    rate: async (req: Request<ExchangeParams>, res: Response) => {
      const body = parse(feedbackBody, req.body);
      const why = body.rating === "down" ? { reason: body.reason ?? null, comment: body.comment || null } : { reason: null, comment: null };
      await deps.conversationService.rate(authOf(res), refOf(req), { rating: body.rating, ...why });
      res.status(204).end();
    },
    unrate: async (req: Request<ExchangeParams>, res: Response) => {
      await deps.conversationService.unrate(authOf(res), refOf(req));
      res.status(204).end();
    },
  };
}