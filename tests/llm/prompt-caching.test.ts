import type Anthropic from "@anthropic-ai/sdk";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { AnthropicLlmProvider } from "../../src/llm/anthropic-llm-provider.js";
import type { LlmProvider, LlmUsage } from "../../src/llm/llm-provider.js";
import { LlmUsageLog } from "../../src/llm/llm-usage-log.js";
import { MeteredLlmStreamProvider } from "../../src/llm/metered-llm-stream-provider.js";
import { estimateCostUsd } from "../../src/llm/pricing.js";
import { AgentService } from "../../src/services/agent-service.js";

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

describe("cache de la conversation de l'agent (7.4)", () => {
  it("cacheConversation → un marque-page pour toute la requête ; sans, rien ne part", async () => {
    const { client, sent } = stubClient({ input_tokens: 10, output_tokens: 2 });
    const provider = new AnthropicLlmProvider(client, "claude-haiku-5-5");
    const request = { messages: [{ role: "user" as const, content: "?" }], maxTokens: 10 };

    await provider.complete({ ...request, cacheConversation: true });
    await provider.complete(request);

    expect(sent[0]).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(sent[1]).not.toHaveProperty("cache_control");
  });

  it("le budget de l'agent compte AUSSI les tokens écrits et relus dans le cache", async () => {
    const sent: boolean[] = [];
    // Chaque tour demande un outil, sans fin : seul le budget peut arrêter la boucle avant les 6 tours.
    const usage: LlmUsage = { inputTokens: 10, outputTokens: 10, cacheWriteTokens: 180, cacheReadTokens: 800 };
    const llm: LlmProvider = {
      name: "stub",
      complete: async (request) => {
        sent.push(request.cacheConversation === true);
        const call = { id: `t${sent.length}`, name: "inconnu", input: {} };
        return { text: "", toolCalls: [call], content: [{ type: "tool_use", ...call }], model: "stub", stopReason: "tool_use", usage };
      },
    };
    const logger = pino({ level: "silent" });
    const agent = new AgentService(llm, new ToolRegistry([], { logger }), {
      logger,
      limits: { maxTurns: 6, maxTotalTokens: 2000, maxTokensPerTurn: 100 },
    });

    const result = await agent.run({ message: "?", ctx: { tenantId: "factura", userId: "agent-1", role: "agent", ticketId: "t1" } });

    expect(sent).toEqual([true, true]); // 1 000 tokens par tour : arrêt après le 2e, pas après le 6e
    expect(result).toMatchObject({ stopReason: "budget_exceeded", usage: { inputTokens: 1980, outputTokens: 20 } });
  });

  it("en streaming, le log d'un appel dit aussi ce que le cache a servi", async () => {
    const log = new LlmUsageLog();
    const usage: LlmUsage = { inputTokens: 10, outputTokens: 10, cacheReadTokens: 800 };
    const metered = new MeteredLlmStreamProvider(
      {
        name: "stub",
        async *stream() {
          yield { type: "done" as const, response: { text: "ok", toolCalls: [], content: [], model: "claude-haiku-5-5", stopReason: "end_turn" as const, usage } };
        },
      },
      log,
    );
    for await (const event of metered.stream({ messages: [], maxTokens: 10 })) expect(event.type).toBe("done");
    expect(log.records[0]).toMatchObject({ inputTokens: 10, cacheReadTokens: 800 });
  });
});