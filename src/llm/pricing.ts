import type { LlmUsage } from "./llm-provider.js";

// Prix en dollars par MILLION de tokens.
interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number; // 5.7d : multiplicateur du prix d'entrée pour une relecture du cache (0,1 par défaut)
}

// 5.7d : prompt caching (tarif public d'Anthropic, à vérifier avant un chiffrage officiel) :
// écrire dans le cache (5 min) coûte 1,25 × le prix d'entrée ; relire coûte 0,1 × (0,05 × pour Opus et Sonnet 5.5).
const CACHE_WRITE = 1.25;
const CACHE_READ_DEFAULT = 0.1;

const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.05 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.05 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.05 }, // 9.5a
  "claude-haiku-5-5": { input: 0.1, output: 0.5 }, // tarif des prompts de 100K tokens ou moins
  fake: { input: 0, output: 0 },
};

export function estimateCostUsd(model: string, usage: LlmUsage): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  const cacheTokens =
    (usage.cacheWriteTokens ?? 0) * CACHE_WRITE + (usage.cacheReadTokens ?? 0) * (price.cacheRead ?? CACHE_READ_DEFAULT);
  return ((usage.inputTokens + cacheTokens) * price.input + usage.outputTokens * price.output) / 1_000_000;
}