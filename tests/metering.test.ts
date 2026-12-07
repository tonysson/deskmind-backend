import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { LlmProvider } from "../src/llm/llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { MeteredLlmProvider } from "../src/llm/metered-llm-provider.js";
import { estimateCostUsd } from "../src/llm/pricing.js";

describe("estimateCostUsd", () => {
  it("calcule le coût d'un appel Opus 5.5", () => {
    const cost = estimateCostUsd("claude-opus-5-5", { inputTokens: 75, outputTokens: 169 });
    expect(cost).toBeCloseTo(0.00368, 6);
  });

  it("renvoie undefined pour un modèle inconnu", () => {
    expect(estimateCostUsd("modele-mystere", { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
  });
});

describe("MeteredLlmProvider", () => {
  it("enregistre chaque appel réussi sans modifier la réponse", async () => {
    const log = new LlmUsageLog();
    const llm = new MeteredLlmProvider(new FakeLlmProvider(["abcdefgh"]), log);

    const res = await llm.complete({ operation: "test", messages: [{ role: "user", content: "abcd" }], maxTokens: 10 });

    expect(res.text).toBe("abcdefgh");
    expect(log.records).toHaveLength(1);
    expect(log.records[0]).toMatchObject({ provider: "fake", operation: "test", ok: true, inputTokens: 1, outputTokens: 2, costUsd: 0 });
  });

  it("enregistre aussi les échecs, puis relance l'erreur", async () => {
    const broken: LlmProvider = {
      name: "broken",
      complete: async () => {
        throw new Error("529 overloaded");
      },
    };
    const log = new LlmUsageLog();
    const llm = new MeteredLlmProvider(broken, log);

    await expect(llm.complete({ messages: [], maxTokens: 10 })).rejects.toThrow("529 overloaded");
    expect(log.summary()).toMatchObject({ calls: 1, failures: 1 });
  });
});