import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import type { FeedbackReviewService } from "../services/feedback-review-service.js";

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  after: z.string().max(500).optional(),
});
const exchangeId = z.uuid("identifiant de réponse invalide");

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
  return parsed.data;
}

// 5.9d-3 : relire les 👎 du tenant (admin).
export function createFeedbackController(deps: { feedbackReviewService: FeedbackReviewService }) {
  return {
    list: async (req: Request, res: Response) => {
      res.json(await deps.feedbackReviewService.list(authOf(res), parse(pageQuery, req.query)));
    },
    markReviewed: async (req: Request<{ exchangeId: string }>, res: Response) => {
      await deps.feedbackReviewService.markReviewed(authOf(res), parse(exchangeId, req.params.exchangeId));
      res.status(204).end();
    },
  };
}