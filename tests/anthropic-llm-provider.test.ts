import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { AnthropicLlmProvider } from "../src/llm/anthropic-llm-provider.js";

function stubClient(apiResponse: unknown) {
  const sent: unknown[] = [];
  const client = {
    messages: {
      create: async (params: unknown) => {
        sent.push(params);
        return apiResponse;
      },
    },
  } as unknown as Anthropic;
  return { client, sent };
}

describe("AnthropicLlmProvider (sans réseau)", () => {
  it("traduit la réponse de l'API vers nos types", async () => {
    const { client, sent } = stubClient({
      model: "claude-opus-5-5",
      stop_reason: "max_tokens",
      content: [
        { type: "thinking", thinking: "", signature: "sig-1" },
        { type: "text", text: "Bonjour " },
        { type: "text", text: "Teyi" },
      ],
      usage: { input_tokens: 12, output_tokens: 3 },
    });
    const llm = new AnthropicLlmProvider(client, "claude-opus-5-5");

    const res = await llm.complete({ system: "Sois bref.", messages: [{ role: "user", content: "Salut" }], maxTokens: 3 });

    expect(res).toEqual({
      text: "Bonjour Teyi", // la réflexion n'est pas dans le texte…
      toolCalls: [],
      content: [
        { type: "reasoning", provider: "anthropic", data: { type: "thinking", thinking: "", signature: "sig-1" } }, // …mais elle est gardée
        { type: "text", text: "Bonjour " },
        { type: "text", text: "Teyi" },
      ],
      model: "claude-opus-5-5",
      stopReason: "max_tokens",
      usage: { inputTokens: 12, outputTokens: 3 },
    });
    expect(sent[0]).toMatchObject({ model: "claude-opus-5-5", max_tokens: 3, system: "Sois bref." });
  });

  it("traduit les outils, les demandes d'outils et les résultats dans les deux sens", async () => {
    const { client, sent } = stubClient({
      model: "claude-opus-5-5",
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Je regarde le compte." },
        { type: "tool_use", id: "toolu_1", name: "getCustomerAccount", input: { customerId: "CUS-0042" } },
      ],
      usage: { input_tokens: 50, output_tokens: 20 },
    });
    const llm = new AnthropicLlmProvider(client, "claude-opus-5-5");

    const res = await llm.complete({
      messages: [
        { role: "user", content: "Plan du client ?" },
        {
          role: "assistant",
          content: [
            { type: "reasoning", provider: "anthropic", data: { type: "thinking", thinking: "", signature: "sig-0" } },
            { type: "tool_use", id: "toolu_0", name: "getCustomerAccount", input: {} },
          ],
        },
        { role: "user", content: [{ type: "tool_result", toolUseId: "toolu_0", content: '{"error":"x"}', isError: true }] },
      ],
      effort: "low",
      tools: [{ name: "getCustomerAccount", description: "Lit le compte", inputSchema: { type: "object", properties: {} } }],
      maxTokens: 100,
    });

    expect(res.stopReason).toBe("tool_use");
    expect(res.toolCalls).toEqual([{ id: "toolu_1", name: "getCustomerAccount", input: { customerId: "CUS-0042" } }]);
    expect(sent[0]).toMatchObject({
      output_config: { effort: "low" },
      tools: [{ name: "getCustomerAccount", description: "Lit le compte", input_schema: { type: "object", properties: {} } }],
      messages: [
        { role: "user", content: "Plan du client ?" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "", signature: "sig-0" }, // la réflexion repart EXACTEMENT comme reçue
            { type: "tool_use", id: "toolu_0", name: "getCustomerAccount", input: {} },
          ],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_0", content: '{"error":"x"}', is_error: true }] },
      ],
    });
  });
    it("envoie effort ET schéma de sortie dans le même output_config", async () => {
    const { client, sent } = stubClient({
      model: "m",
      stop_reason: "end_turn",
      content: [{ type: "text", text: '{"ok":true}' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };

    await new AnthropicLlmProvider(client, "m").complete({
      messages: [{ role: "user", content: "?" }],
      maxTokens: 10,
      effort: "low",
      outputSchema: schema,
    });
    await new AnthropicLlmProvider(client, "m").complete({ messages: [{ role: "user", content: "?" }], maxTokens: 10 });

    expect(sent[0]).toMatchObject({ output_config: { effort: "low", format: { type: "json_schema", schema } } });
    expect(sent[1]).not.toHaveProperty("output_config"); // rien demandé : on n'envoie rien
  });
});