import type { AuthContext } from "../auth/auth-context.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import { canViewAgentQuality } from "../policies/agent-quality.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type { AgentAnswerRepository, AnswerRating, FlaggedAgentAnswer, SavedAnswer, WeeklyQuality } from "../repositories/agent-answer-repository.js";
import { type ForwardPage, type ForwardQuery, toForwardPage, toKeyset } from "./conversation-service.js";

// 9.5b : garder chaque réponse de l'agent, puis l'avis de la personne qui l'a lue.
export class AgentAnswerService {
  constructor(
    private readonly answers: AgentAnswerRepository,
    private readonly logger: Logger,
  ) {}

  // La base est en panne ? La personne du support garde sa réponse à l'écran : elle ne pourra pas la noter, c'est tout.
  async record(auth: AuthContext, ticketId: string, answer: string): Promise<string | null> {
    try {
      return await this.answers.save(auth.tenantId, ticketId, answer);
    } catch (err) {
      this.logger.error({ event: "agent_answer.save_error", ticketId, err }, "réponse de l'agent non enregistrée");
      return null;
    }
  }

  // 9.5b-5 : ce que l'écran affiche quand on ouvre ou recharge le ticket.
  latest(auth: AuthContext, ticketId: string): Promise<SavedAnswer | null> {
    return this.answers.latest(auth.tenantId, ticketId);
  }

  // 9.5c : pas de paramètre « tenantId ». On ne peut même pas DEMANDER les chiffres d'un autre client.
  async weeklyQuality(auth: AuthContext): Promise<WeeklyQuality[]> {
    requireQualityAccess(auth);
    return this.answers.weeklyQuality(auth.tenantId);
  }

  // 9.5c-3 : les réponses notées 👎, page par page.
  async flagged(auth: AuthContext, query: ForwardQuery): Promise<ForwardPage<FlaggedAgentAnswer>> {
    requireQualityAccess(auth);
    return toForwardPage(await this.answers.listFlagged(auth.tenantId, toKeyset(query)));
  }

  // Le commentaire est du texte libre : on le masque avant de l'enregistrer, comme partout.
  async rate(auth: AuthContext, ticketId: string, answerId: string, rating: AnswerRating): Promise<void> {
    const safe: AnswerRating =
      rating.rating === "down" && rating.comment ? { rating: "down", comment: redactSensitive(rating.comment).text } : rating;
    if (!(await this.answers.rate(auth.tenantId, ticketId, answerId, safe))) throw new NotFoundError("Réponse introuvable");
  }
}

function requireQualityAccess(auth: AuthContext): void {
  if (!canViewAgentQuality(auth)) throw new ForbiddenError("Réservé aux responsables du support");
}