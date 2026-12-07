import { describe, expect, it } from "vitest";
import { AnswerJudge, parseVerdict } from "../../src/evals/answer-judge.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import type { LlmProvider } from "../../src/llm/llm-provider.js";

describe("AnswerJudge", () => {
  it("donne au juge la question, la référence et la réponse, et lit son verdict JSON", async () => {
    const llm = new FakeLlmProvider(['{"verdict": "correct", "raison": "Même délai."}']);

    const verdict = await new AnswerJudge(llm).judge("Délai ?", "10 jours ouvrés.", "Sous 10 jours ouvrés [factura/cgv#4].");

    expect(verdict).toEqual({ verdict: "correct", raison: "Même délai." });
    const prompt = llm.calls[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("<reference>10 jours ouvrés.</reference>");
    expect(prompt).toContain("Sous 10 jours ouvrés");
  });

  it("accepte un JSON entouré de texte ou de ```json", () => {
    expect(parseVerdict('```json\n{"verdict": "partiel", "raison": "Manque le prix."}\n```').verdict).toBe("partiel");
  });

  it("refuse un verdict hors format", () => {
    expect(() => parseVerdict('{"verdict": "plutôt bien", "raison": "?"}')).toThrow(/hors format/);
    expect(() => parseVerdict("Je pense que c'est correct.")).toThrow(/sans JSON/);
  });
    it("refuse un verdict coupé par max_tokens", async () => {
    const truncated: LlmProvider = {
      name: "truncated",
      complete: async () => ({ text: '{"verdict": "correct", "raison": "L\'assistant', model: "fake", toolCalls: [], content: [], stopReason: "max_tokens", usage: { inputTokens: 1, outputTokens: 1 } }),
    };

    await expect(new AnswerJudge(truncated).judge("?", "!", "!")).rejects.toThrow(/coupé/);
  });
});