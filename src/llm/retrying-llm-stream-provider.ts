import { LlmError } from "./llm-error.js";
import type { LlmRequest, LlmStreamEvent, LlmStreamProvider } from "./llm-provider.js";
import { backoffDelay, realSleep, type RetryOptions } from "./retrying-llm-provider.js";

// Réessayer un FLUX, mais seulement tant que RIEN n'a été envoyé.
//  - échec AVANT le 1er morceau (429, 529, connexion) : personne n'a rien vu, on peut recommencer en silence ;
//  - échec APRÈS un morceau : l'écran a déjà affiché du texte. Recommencer le dupliquerait ou le
//    contredirait : on laisse remonter l'erreur, et l'appelant décide (message, bouton Réessayer).
export class RetryingLlmStreamProvider implements LlmStreamProvider {
  readonly name: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly inner: LlmStreamProvider,
    private readonly options: RetryOptions,
  ) {
    this.name = inner.name;
    this.sleep = options.sleep ?? realSleep;
  }

  async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
    for (let attempt = 1; ; attempt++) {
      let started = false; // au moins un événement est-il parti vers l'appelant ?
      try {
        for await (const event of this.inner.stream(request, signal)) {
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        const canRetry = !started && error instanceof LlmError && error.retryable && !signal?.aborted;
        if (!canRetry || attempt >= this.options.maxAttempts) throw error;
        await this.sleep(error.retryAfterMs ?? backoffDelay(attempt, this.options.baseDelayMs));
      }
    }
  }
}
