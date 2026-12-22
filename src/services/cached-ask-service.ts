import { answerCacheKey } from "../cache/answer-cache-key.js";
import type { Logger } from "../observability/logger.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type { AnswerCacheRepository } from "../repositories/answer-cache-repository.js";
import type { KnowledgeVersionRepository } from "../repositories/knowledge-version-repository.js";
import type { SearchFilter } from "../retrieval/retriever.js";
import type { AskResult, AskService, AskStreamEvent } from "./ask-service.js";

// Ce qu'on range : la réponse vérifiée, sans les durées (elles décrivent UN calcul, pas la réponse).
export type CachedAnswer = Omit<AskResult, "timings" | "cached">;

export interface CachedAskOptions {
  pipeline: string; // ce qui fabrique la réponse (modèles, prompts, recherche) : entre dans la clé
  ttlSeconds: number;
  isDegraded?: () => boolean; // la réécriture ou le reranking s'est replié pendant CETTE requête
  logger: Logger;
}

// 5.8b : un AskService qui ENVELOPPE un autre AskService, comme les décorateurs de recherche (5.6b, 5.7b).
// Réponse trouvée → un seul événement « done ». Sinon → le vrai service, et on range sa réponse à la fin.
export class CachedAskService implements Pick<AskService, "stream"> {
  constructor(
    private readonly inner: Pick<AskService, "stream">,
    private readonly answers: AnswerCacheRepository<CachedAnswer>,
    private readonly versions: KnowledgeVersionRepository,
    private readonly options: CachedAskOptions,
  ) {}

  async *stream(rawQuestion: string, filter: SearchFilter, signal?: AbortSignal): AsyncIterable<AskStreamEvent> {
    const started = performance.now();
    const { text: question, kinds } = redactSensitive(rawQuestion);
    // Une carte ou un IBAN dans la question : un cas personnel, que personne d'autre ne posera. On ne garde rien.
    if (kinds.length > 0) {
      yield* this.inner.stream(rawQuestion, filter, signal);
      return;
    }

    // La clé est faite AVANT la recherche. Si la documentation change pendant que le LLM écrit,
    // la réponse sera rangée sous l'ANCIENNE version : introuvable, donc jamais servie périmée.
    const { key, hit } = await this.lookup(question, filter);
    if (hit) {
      const elapsed = performance.now() - started;
      yield { type: "done", ...hit, cached: true, timings: { retrievalMs: 0, llmMs: 0, firstTokenMs: elapsed } };
      return;
    }

    for await (const event of this.inner.stream(rawQuestion, filter, signal)) {
      yield event; // d'abord l'utilisateur, ensuite le cache : ranger ne le fait pas attendre
      if (event.type === "done" && key && this.isWorthKeeping(event)) await this.store(key, filter.tenantId, event);
    }
  }

  // On ne garde que ce qu'on est content de resservir 24 h :
  // - pas un « je ne sais pas » (le LLM trouvera peut-être la prochaine fois) ;
  // - pas une sortie que le contrôle a dû corriger ou bloquer ;
  // - pas une réponse calculée en mode dégradé (repli) : elle est moins bonne que d'habitude.
  private isWorthKeeping(result: AskResult): boolean {
    return result.answered && result.outputFlags.length === 0 && !this.options.isDegraded?.();
  }

  // Fail open : le cache est une OPTIMISATION. S'il est en panne, on répond comme avant, et on le dit dans les logs.
  private async lookup(question: string, filter: SearchFilter): Promise<{ key: string | null; hit: CachedAnswer | null }> {
    try {
      const knowledgeVersion = await this.versions.current(filter.tenantId);
      const key = answerCacheKey({ filter, question, knowledgeVersion, pipeline: this.options.pipeline });
      return { key, hit: await this.answers.get(key) };
    } catch (err) {
      this.options.logger.warn({ event: "kb.cache.error", step: "read", err }, "cache illisible : réponse calculée normalement");
      return { key: null, hit: null };
    }
  }

  private async store(key: string, tenantId: string, result: AskResult): Promise<void> {
    const { answered, answer, citations, context, outputFlags, redactions, model } = result;
    try {
      await this.answers.put(key, tenantId, { answered, answer, citations, context, outputFlags, redactions, model }, this.options.ttlSeconds);
    } catch (err) {
      this.options.logger.warn({ event: "kb.cache.error", step: "write", err }, "réponse non gardée dans le cache");
    }
  }
}