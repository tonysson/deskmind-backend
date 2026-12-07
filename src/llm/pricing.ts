import type { LlmUsage } from "./llm-provider.js";

// Prix en dollars par MILLION de tokens.
interface ModelPrice {
  input: number;
  output: number;
}

const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 }, // tarif des prompts de 100K tokens ou moins
  fake: { input: 0, output: 0 },
};

export function estimateCostUsd(model: string, usage: LlmUsage): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}