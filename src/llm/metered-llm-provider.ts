import type { LlmProvider, LlmRequest, LlmResponse } from "./llm-provider.js";
import type { LlmCallRecorder } from "./llm-usage-log.js";
import { estimateCostUsd } from "./pricing.js";

export class MeteredLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly inner: LlmProvider;
  private readonly log: LlmCallRecorder;

  constructor(inner: LlmProvider, log: LlmCallRecorder) {
    this.inner = inner;
    this.log = log;
    this.name = inner.name;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = performance.now();
    const operation = request.operation ?? "unknown";
    try {
      const response = await this.inner.complete(request);
      this.log.record({
        provider: this.inner.name,
        model: response.model,
        operation,
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        // 5.7d : dans la ligne llm.call, on voit si le cache a servi (et le coût en tient compte).
        ...(response.usage.cacheWriteTokens ? { cacheWriteTokens: response.usage.cacheWriteTokens } : {}),
        ...(response.usage.cacheReadTokens ? { cacheReadTokens: response.usage.cacheReadTokens } : {}),
        costUsd: estimateCostUsd(response.model, response.usage),
        stopReason: response.stopReason,
      });
      return response;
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