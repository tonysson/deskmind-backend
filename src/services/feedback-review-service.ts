import type { AuthContext } from "../auth/auth-context.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { canManageKnowledge } from "../policies/knowledge-admin.js";
import type { FeedbackRepository, FlaggedAnswer } from "../repositories/feedback-repository.js";
import { type ForwardPage, type ForwardQuery, toForwardPage, toKeyset } from "./conversation-service.js";

// 5.9d-3 : les réponses signalées par 👎, à relire par un admin. La même règle que la base de connaissances :
// celui qui peut corriger un document est celui qui relit ce qui ne va pas.
export class FeedbackReviewService {
  constructor(private readonly feedback: FeedbackRepository) {}

  async list(auth: AuthContext, query: ForwardQuery): Promise<ForwardPage<FlaggedAnswer>> {
    requireAdmin(auth);
    return toForwardPage(await this.feedback.listToReview(auth.tenantId, toKeyset(query)));
  }

  // « Traité » : la réponse sort de la liste. Si l'utilisateur change ensuite son avis, elle y revient (voir saveFeedback).
  async markReviewed(auth: AuthContext, exchangeId: string): Promise<void> {
    requireAdmin(auth);
    if (!(await this.feedback.markReviewed(exchangeId, auth.tenantId))) throw new NotFoundError("Signalement introuvable");
  }
}

function requireAdmin(auth: AuthContext): void {
  if (!canManageKnowledge(auth)) throw new ForbiddenError("Réservé aux admins de la base de connaissances");
}