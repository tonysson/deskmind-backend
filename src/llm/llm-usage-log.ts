
export interface LlmCallRecord {
  provider: string;
  model: string;
  operation: string;
  ok: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number; // 5.7d : prompt caching (absent = pas de cache)
  cacheReadTokens?: number;
  costUsd: number | undefined;
  stopReason?: string;
  error?: string;
}

// Toute destination capable de recevoir une ligne : un tableau en mémoire, un logger…
export interface LlmCallRecorder {
  record(entry: LlmCallRecord): void;
}

export class LlmUsageLog {
  readonly records: LlmCallRecord[] = [];

  record(entry: LlmCallRecord): void {
    this.records.push(entry);
  }

  summary() {
    let costUsd = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    for (const r of this.records) {
      costUsd += r.costUsd ?? 0;
      inputTokens += r.inputTokens;
      outputTokens += r.outputTokens;
    }
    return {
      calls: this.records.length,
      failures: this.records.filter((r) => !r.ok).length,
      inputTokens,
      outputTokens,
      costUsd,
    };
  }
}