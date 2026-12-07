import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";

describe("FakeLlmProvider", () => {
  it("renvoie les réponses scriptées dans l'ordre, puis une réponse par défaut", async () => {
    const llm = new FakeLlmProvider(["un", "deux"]);
    const ask = () => llm.complete({ messages: [{ role: "user", content: "?" }], maxTokens: 50 });

    expect((await ask()).text).toBe("un");
    expect((await ask()).text).toBe("deux");
    expect((await ask()).text).toBe("Réponse factice");
  });

  it("enregistre chaque requête reçue", async () => {
    const llm = new FakeLlmProvider();
    await llm.complete({ system: "Tu es un agent de support.", messages: [{ role: "user", content: "Bonjour" }], maxTokens: 100 });

    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.system).toBe("Tu es un agent de support.");
  });

  it("renvoie un usage en tokens", async () => {
    const llm = new FakeLlmProvider(["abcdefgh"]);
    const res = await llm.complete({ messages: [{ role: "user", content: "abcd" }], maxTokens: 10 });

    expect(res.usage).toEqual({ inputTokens: 1, outputTokens: 2 });
  });
    it("peut simuler une demande d'outil", async () => {
    const llm = new FakeLlmProvider([{ toolCalls: [{ id: "t1", name: "getCustomerAccount", input: { customerId: "CUS-0042" } }] }]);

    const res = await llm.complete({ messages: [{ role: "user", content: "Plan ?" }], maxTokens: 50 });

    expect(res.stopReason).toBe("tool_use");
    expect(res.toolCalls[0]?.name).toBe("getCustomerAccount");
  });
});