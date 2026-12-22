import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { AnthropicLlmProvider } from "../../src/llm/anthropic-llm-provider.js";
import { estimateCostUsd } from "../../src/llm/pricing.js";

// 5.7d : prompt caching. Un faux client Anthropic, comme dans anthropic-llm-provider.test.ts.
function stubClient(usage: Record<string, number>) {
  const sent: unknown[] = [];
  const client = {
    messages: {
      create: async (params: unknown) => {
        sent.push(params);
        return { model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage };
      },
    },
  } as unknown as Anthropic;
  return { client, sent };
}

describe("prompt caching (5.7d)", () => {
  it("un bloc cache: true part avec cache_control ; les autres sans", async () => {
    const { client, sent } = stubClient({ input_tokens: 10, output_tokens: 2 });

    await new AnthropicLlmProvider(client, "claude-haiku-5-5").complete({
      messages: [{ role: "user", content: [{ type: "text", text: "<document>…</document>", cache: true }, { type: "text", text: "<chunk>…</chunk>" }] }],
      maxTokens: 10,
    });

    expect(sent[0]).toMatchObject({
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "<document>…</document>", cache_control: { type: "ephemeral" } }, { type: "text", text: "<chunk>…</chunk>" }],
        },
      ],
    });
    expect((sent[0] as { messages: { content: object[] }[] }).messages[0]!.content[1]).not.toHaveProperty("cache_control");
  });

  it("lit les tokens écrits et relus dans le cache (comptés À PART par l'API)", async () => {
    const { client } = stubClient({ input_tokens: 40, output_tokens: 60, cache_creation_input_tokens: 0, cache_read_input_tokens: 900 });

    const res = await new AnthropicLlmProvider(client, "claude-haiku-5-5").complete({ messages: [{ role: "user", content: "?" }], maxTokens: 10 });

    expect(res.usage).toEqual({ inputTokens: 40, outputTokens: 60, cacheReadTokens: 900 }); // 0 écrit → champ absent
  });

  it("le coût compte le cache : écrire = 1,25 × le prix d'entrée, relire = 0,1 ×", () => {
    // Haiku 5.5 : 0,10 $ / M en entrée, 0,50 $ / M en sortie.
    const written = estimateCostUsd("claude-haiku-5-5", { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000 });
    const read = estimateCostUsd("claude-haiku-5-5", { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 });

    expect(written).toBeCloseTo(0.125, 6);
    expect(read).toBeCloseTo(0.01, 6);
  });
});