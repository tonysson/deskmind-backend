import { randomUUID } from "node:crypto";
import type { AuthContext } from "../auth/auth-context.js";
import { NotFoundError, ValidationError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import type { AskScope } from "../policies/knowledge-access.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type {
  ConversationRepository,
  ConversationSummary,
  ExchangeRef,
  Feedback,
  KeysetPage,
  KeysetQuery,
  StoredExchange,
} from "../repositories/conversation-repository.js";
import { decodeCursor, encodeCursor } from "../types/page.js";
import type { AskResult } from "./ask-service.js";
import type { StandaloneQuestionWriter } from "./standalone-question-writer.js";

const TITLE_CHARS = 80;
const HISTORY_EXCHANGES = 3; // 5.9b : assez pour savoir de quoi on parle, sans payer toute la conversation à chaque question

// 5.9c : ce que le contrôleur demande (un curseur opaque), et ce qu'il renvoie.
export interface ForwardQuery {
  limit: number;
  after?: string | undefined;
}
export interface ForwardPage<T> {
  items: T[];
  nextCursor: string | null; // null = c'était la dernière page
}

export interface SavedExchange {
  conversationId: string; // le front le renvoie avec la question suivante
  exchangeId: string; // la cible du 👍 / 👎 (5.9d)
}

// 5.9a : l'historique des conversations de /ask. Chacun ne voit et ne continue que les SIENNES.
export class ConversationService {
  constructor(
    private readonly conversations: ConversationRepository,
    private readonly logger: Logger,
    private readonly questions?: Pick<StandaloneQuestionWriter, "write">, // 5.9b : absent = chaque question est lue seule
  ) {}

  // 5.9c : MES conversations, la plus récente d'abord.
  async list(auth: AuthContext, query: ForwardQuery): Promise<ForwardPage<ConversationSummary>> {
    return toForwardPage(await this.conversations.listByOwner(auth, toKeyset(query)));
  }

  // 5.9c : relire une conversation, le dernier échange d'abord (comme l'écran). Pas la mienne → 404.
  async exchanges(auth: AuthContext, conversationId: string, query: ForwardQuery): Promise<ForwardPage<StoredExchange>> {
    const keyset = toKeyset(query);
    await this.requireOwn(auth, conversationId);
    return toForwardPage(await this.conversations.listExchanges(conversationId, keyset));
  }

  // 5.9c-4 : supprimer une de MES conversations. Déjà supprimée, ou à un autre → le même 404.
  async remove(auth: AuthContext, conversationId: string): Promise<void> {
    if (!(await this.conversations.delete(conversationId, auth))) throw new NotFoundError("Conversation introuvable");
  }

  // 5.9d : 👍 ou 👎 sur une réponse de MA conversation. Le commentaire est du texte libre : on masque, comme la question.
  async rate(auth: AuthContext, target: ExchangeRef, feedback: Feedback): Promise<void> {
    const comment = feedback.comment && redactSensitive(feedback.comment).text;
    if (!(await this.conversations.saveFeedback(target, auth, { ...feedback, comment }))) throw new NotFoundError("Réponse introuvable");
  }

  // Retirer son avis. Il n'y en avait pas ? Le résultat voulu est déjà là : ce n'est pas une erreur.
  async unrate(auth: AuthContext, target: ExchangeRef): Promise<void> {
    await this.conversations.deleteFeedback(target, auth);
  }

  // Avant de répondre : la conversation à continuer est-elle à moi ? La MÊME réponse (404) si elle n'existe pas
  // et si elle est à un autre : dire « interdit » confirmerait qu'elle existe.
  async requireOwn(auth: AuthContext, conversationId: string): Promise<void> {
    if (!(await this.conversations.belongsTo(conversationId, auth))) throw new NotFoundError("Conversation introuvable");
  }

  // 5.9b : « et en business ? » → la question complète. C'est ELLE qu'on cherche, qu'on met en cache et qu'on donne au LLM.
  // Appeler requireOwn AVANT : cette méthode lit la conversation sans revérifier à qui elle est.
  // Fail open : en cas de panne, on prend la question telle qu'elle a été tapée, comme avant la 5.9b.
  async standaloneQuestion(conversationId: string, question: string, scope: AskScope): Promise<string> {
    if (!this.questions) return question;
    // Une carte ou un mot de passe : on ne touche à rien. AskService masque, signale et ne met pas en cache, comme d'habitude.
    if (redactSensitive(question).kinds.length > 0) return question;
    try {
      const history = await this.conversations.recent(conversationId, { scope, limit: HISTORY_EXCHANGES });
      if (history.length === 0) return question; // rien à relire (ou rien de public) : pas d'appel au LLM
      return await this.questions.write(history, question);
    } catch (err) {
      this.logger.warn({ event: "kb.follow_up.error", err }, "question de suivi non réécrite : question brute utilisée");
      return question;
    }
  }

  // Après la réponse : on range l'échange. Sans conversationId, une nouvelle conversation commence.
  // Fail open : l'utilisateur a déjà sa réponse sous les yeux, un historique en panne ne doit pas la lui retirer.
  async record(
    auth: AuthContext,
    asked: { conversationId?: string | undefined; question: string; scope: AskScope; understoodAs?: string | undefined },
    result: AskResult,
  ): Promise<SavedExchange | null> {
    // La même règle que pour le LLM (3.7e) : une carte ou un mot de passe ne va pas dans la base non plus.
    const { text: question } = redactSensitive(asked.question);
    const saved = { conversationId: asked.conversationId ?? randomUUID(), exchangeId: randomUUID() };
    try {
      await this.conversations.append(auth, {
        id: saved.exchangeId,
        conversationId: saved.conversationId,
        title: question.length > TITLE_CHARS ? `${question.slice(0, TITLE_CHARS)}…` : question,
        question,
        understoodAs: asked.understoodAs ? redactSensitive(asked.understoodAs).text : null, // 5.9d-3
        scope: asked.scope,
        answered: result.answered,
        answer: result.answer,
        citations: result.citations,
        model: result.model,
      });
      return saved;
    } catch (err) {
      this.logger.error({ event: "conversation.save_error", err }, "échange non enregistré dans l'historique");
      return null;
    }
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Un curseur abîmé ou inventé → 400. L'id est vérifié ici : PostgreSQL répondrait par une erreur de syntaxe (500).
export function toKeyset({ limit, after }: ForwardQuery): KeysetQuery {
  if (after === undefined) return { limit, after: null };
  const key = decodeCursor(after);
  if (!key || !UUID.test(key.id)) throw new ValidationError("curseur de pagination invalide");
  return { limit, after: key };
}

export function toForwardPage<T>({ items, nextKey }: KeysetPage<T>): ForwardPage<T> {
  return { items, nextCursor: nextKey ? encodeCursor(nextKey) : null };
}