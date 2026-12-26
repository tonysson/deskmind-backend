import type { LlmRequest, LlmStreamEvent, LlmStreamProvider } from "./llm-provider.js";
import type { LlmCallRecorder } from "./llm-usage-log.js";
import { estimateCostUsd } from "./pricing.js";

// Le même compteur que MeteredLlmProvider, pour les flux : on note l'appel à la FIN du flux (ou à l'échec).
export class MeteredLlmStreamProvider implements LlmStreamProvider {
  readonly name: string;
  private readonly inner: LlmStreamProvider;
  private readonly log: LlmCallRecorder;

  constructor(inner: LlmStreamProvider, log: LlmCallRecorder) {
    this.inner = inner;
    this.log = log;
    this.name = inner.name;
  }

  async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
    const started = performance.now();
    const operation = request.operation ?? "unknown";
    try {
      for await (const event of this.inner.stream(request, signal)) {
        if (event.type === "done") {
          const { response } = event;
          this.log.record({
            provider: this.inner.name,
            model: response.model,
            operation,
            ok: true,
            latencyMs: Math.round(performance.now() - started),
            inputTokens: response.usage.inputTokens,
            outputTokens: response.usage.outputTokens,
              // 7.4 : comme dans MeteredLlmProvider (5.7d). Sans ces deux champs, le log ne dirait pas si le cache sert.
            ...(response.usage.cacheWriteTokens ? { cacheWriteTokens: response.usage.cacheWriteTokens } : {}),
            ...(response.usage.cacheReadTokens ? { cacheReadTokens: response.usage.cacheReadTokens } : {}),
            costUsd: estimateCostUsd(response.model, response.usage),
            stopReason: response.stopReason,
          });
        }
        yield event;
      }
    } catch (error) {
      this.log.record({
        provider: this.inner.name,
        model: "unknown",
        operation,
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        inputTokens: 0,
        outputTokens: 0,
        costUsd: undefined,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}