import { describe, expect, it } from "vitest";
import { LlmError } from "../src/llm/llm-error.js";
import type { LlmProvider, LlmResponse } from "../src/llm/llm-provider.js";
import { RetryingLlmProvider } from "../src/llm/retrying-llm-provider.js";

const OK: LlmResponse = { text: "ok", model: "fake", toolCalls: [], content: [], stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };

// Un faux provider qui échoue selon un scénario : une erreur, puis une autre, puis "ok".
function flaky(script: Array<LlmError | "ok">) {
  const provider = {
    name: "flaky",
    calls: 0,
    async complete() {
      const step = script[provider.calls++] ?? "ok";
      if (step === "ok") return OK;
      throw step;
    },
  } satisfies LlmProvider & { calls: number };
  return provider;
}

function withRetries(inner: LlmProvider, waits: number[]) {
  return new RetryingLlmProvider(inner, {
    maxAttempts: 3,
    baseDelayMs: 100,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
}

const ask = { messages: [], maxTokens: 10 };

describe("RetryingLlmProvider", () => {
  it("réessaie une erreur temporaire puis réussit", async () => {
    const inner = flaky([new LlmError("overloaded", "529"), new LlmError("timeout", "lent"), "ok"]);
    const waits: number[] = [];

    const res = await withRetries(inner, waits).complete(ask);

    expect(res.text).toBe("ok");
    expect(inner.calls).toBe(3);
    expect(waits).toHaveLength(2);
    expect(waits[1]!).toBeGreaterThanOrEqual(100); // la 2e attente est plus longue (backoff exponentiel)
  });

  it("ne réessaie PAS une erreur définitive", async () => {
    const inner = flaky([new LlmError("auth", "clé invalide")]);

    await expect(withRetries(inner, []).complete(ask)).rejects.toMatchObject({ kind: "auth" });
    expect(inner.calls).toBe(1);
  });

  it("abandonne après maxAttempts", async () => {
    const overloaded = new LlmError("overloaded", "529");
    const inner = flaky([overloaded, overloaded, overloaded, overloaded]);

    await expect(withRetries(inner, []).complete(ask)).rejects.toBe(overloaded);
    expect(inner.calls).toBe(3);
  });

  it("respecte le délai retry-after demandé par l'API", async () => {
    const inner = flaky([new LlmError("rate_limited", "429", { retryAfterMs: 2000 }), "ok"]);
    const waits: number[] = [];

    await withRetries(inner, waits).complete(ask);

    expect(waits).toEqual([2000]);
  });
});