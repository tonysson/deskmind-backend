import Anthropic from "@anthropic-ai/sdk";
import { AnthropicLlmProvider } from "../src/llm/anthropic-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { MeteredLlmProvider } from "../src/llm/metered-llm-provider.js";
import { RetryingLlmProvider } from "../src/llm/retrying-llm-provider.js";

const model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
const timeout = Number(process.env.LLM_TIMEOUT_MS ?? 30_000);

// maxRetries: 0 → c'est NOTRE décorateur qui gère les retries, pas le SDK.
const client = new Anthropic({ maxRetries: 0, timeout });
const usageLog = new LlmUsageLog();
const llm = new RetryingLlmProvider(
  new MeteredLlmProvider(new AnthropicLlmProvider(client, model), usageLog),
  { maxAttempts: 3, baseDelayMs: 500 },
);

try {
  for (let i = 1; i <= 3; i++) {
    const res = await llm.complete({
      operation: "hello",
      system: "Tu es l'assistant d'une équipe de support client. Réponds en français, en deux phrases maximum.",
      messages: [{ role: "user", content: "Un client a été prélevé deux fois ce mois-ci. Que lui répondre ?" }],
      maxTokens: 300,
    });
    console.log(`#${i}`, res.text.slice(0, 80), "…");
  }
} catch (error) {
  console.error("❌ Échec définitif :", error);
} finally {
  console.table(usageLog.records);
  console.log(usageLog.summary());
}