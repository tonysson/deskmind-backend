import Anthropic from "@anthropic-ai/sdk";
import { AnthropicLlmProvider } from "./anthropic-llm-provider.js";
import { FakeLlmProvider } from "./fake-llm-provider.js";
import type { LlmProvider, LlmStreamProvider } from "./llm-provider.js";
import type { LlmCallRecorder } from "./llm-usage-log.js";
import { MeteredLlmProvider } from "./metered-llm-provider.js";
import { MeteredLlmStreamProvider } from "./metered-llm-stream-provider.js";
import { RetryingLlmProvider } from "./retrying-llm-provider.js";
import { RetryingLlmStreamProvider } from "./retrying-llm-stream-provider.js";

export interface Llm {
  llm: LlmProvider; // appels « question → réponse complète »
  streamer: LlmStreamProvider; // appels en streaming
}

// Choisit et assemble le LLM selon la configuration (variables d'environnement).
export function createLlm(env: NodeJS.ProcessEnv, recorder: LlmCallRecorder): Llm {
  const kind = env.LLM_PROVIDER ?? "fake";

  let base: LlmProvider & LlmStreamProvider;
  if (kind === "anthropic") {
    const client = new Anthropic({ maxRetries: 0, timeout: Number(env.LLM_TIMEOUT_MS ?? 30_000) });
    base = new AnthropicLlmProvider(client, env.ANTHROPIC_MODEL ?? "claude-opus-5-5");
  } else if (kind === "fake") {
    base = new FakeLlmProvider([], { delayMs: 80 });
  } else {
    throw new Error(`LLM_PROVIDER inconnu : ${kind}`);
  }

  return {
    llm: new RetryingLlmProvider(new MeteredLlmProvider(base, recorder), { maxAttempts: 3, baseDelayMs: 500 }),
    // Retry en streaming SEULEMENT avant le 1er morceau : une fois du texte à l'écran, on ne recommence pas en silence.
    streamer: new RetryingLlmStreamProvider(new MeteredLlmStreamProvider(base, recorder), { maxAttempts: 3, baseDelayMs: 500 }),
  };
}
