import { describe, expect, it } from "vitest";
import { LlmError } from "../../src/llm/llm-error.js";
import type { LlmResponse, LlmStreamEvent, LlmStreamProvider } from "../../src/llm/llm-provider.js";
import { RetryingLlmStreamProvider } from "../../src/llm/retrying-llm-stream-provider.js";

const OK: LlmResponse = { text: "ok", toolCalls: [], content: [], model: "fake", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };

// Chaque tentative suit un scénario : échouer tout de suite, échouer APRÈS un morceau, ou réussir.
type Attempt = "fail_now" | "fail_after_text" | "ok";
function flakyStream(script: Attempt[]) {
  const provider = {
    name: "flaky",
    calls: 0,
    async *stream(): AsyncIterable<LlmStreamEvent> {
      const step = script[provider.calls++] ?? "ok";
      if (step === "fail_now") throw new LlmError("overloaded", "529");
      yield { type: "text_delta", text: "Bonjour " };
      if (step === "fail_after_text") throw new LlmError("overloaded", "529 au milieu");
      yield { type: "done", response: OK };
    },
  } satisfies LlmStreamProvider & { calls: number };
  return provider;
}

const noWait = { maxAttempts: 3, baseDelayMs: 1, sleep: async () => {} };
const ask = { messages: [], maxTokens: 10 };

async function drain(provider: LlmStreamProvider) {
  const events: LlmStreamEvent[] = [];
  for await (const event of provider.stream(ask)) events.push(event);
  return events;
}

describe("RetryingLlmStreamProvider", () => {
  it("réessaie un échec AVANT le 1er morceau, sans rien dupliquer", async () => {
    const inner = flakyStream(["fail_now", "fail_now", "ok"]);

    const events = await drain(new RetryingLlmStreamProvider(inner, noWait));

    expect(inner.calls).toBe(3);
    expect(events.filter((e) => e.type === "text_delta")).toHaveLength(1);
  });

  it("ne réessaie PAS après un morceau déjà envoyé", async () => {
    const inner = flakyStream(["fail_after_text", "ok"]);

    await expect(drain(new RetryingLlmStreamProvider(inner, noWait))).rejects.toMatchObject({ kind: "overloaded" });
    expect(inner.calls).toBe(1);
  });

  it("ne réessaie pas une erreur définitive", async () => {
    const inner = {
      name: "auth",
      calls: 0,
      // eslint-disable-next-line require-yield
      async *stream(): AsyncIterable<LlmStreamEvent> {
        inner.calls++;
        throw new LlmError("auth", "clé invalide");
      },
    };

    await expect(drain(new RetryingLlmStreamProvider(inner, noWait))).rejects.toMatchObject({ kind: "auth" });
    expect(inner.calls).toBe(1);
  });
});
