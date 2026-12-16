import { LlmError } from "./llm-error.js";
import type { LlmProvider, LlmRequest, LlmResponse } from "./llm-provider.js";

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

export const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// 1re attente ≈ base, 2e ≈ 2 × base, 3e ≈ 4 × base… avec un peu de hasard (« jitter »).
// Exportée : le retry des flux (retrying-llm-stream-provider.ts) attend de la même façon.
export function backoffDelay(attempt: number, baseDelayMs: number): number {
  const exponential = baseDelayMs * 2 ** (attempt - 1);
  return Math.round(exponential * (0.5 + Math.random() / 2));
}

export class RetryingLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly inner: LlmProvider;
  private readonly options: RetryOptions;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(inner: LlmProvider, options: RetryOptions) {
    this.inner = inner;
    this.options = options;
    this.name = inner.name;
    this.sleep = options.sleep ?? realSleep;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.inner.complete(request);
      } catch (error) {
        const canRetry = error instanceof LlmError && error.retryable;
        if (!canRetry || attempt >= this.options.maxAttempts) throw error;
        await this.sleep(error.retryAfterMs ?? backoffDelay(attempt, this.options.baseDelayMs));
      }
    }
  }
}
