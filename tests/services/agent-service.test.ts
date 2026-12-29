import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, type ToolContext } from "../../src/agent/tools/tool.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { FakeLlmProvider, type FakeTurn } from "../../src/llm/fake-llm-provider.js";
import { AgentService, type AgentLimits } from "../../src/services/agent-service.js";

const ctx: ToolContext = { tenantId: "factura", userId: "u1", role: "agent", ticketId: "t1", customerId: "CUS-0042" };
const silent = pino({ level: "silent" });

// Un outil qui renvoie le client du contexte : on vérifie que le contexte arrive bien jusqu'à lui.
const whoAmI = defineTool({
  name: "whoAmI",
  description: "Le client du ticket",
  args: z.object({}),
  execute: async (_args, c) => ({ customerId: c.customerId }),
});

function setup(turns: FakeTurn[], limits?: AgentLimits) {
  const llm = new FakeLlmProvider(turns);
  const registry = new ToolRegistry([whoAmI], { logger: silent });
  const agent = new AgentService(llm, registry, { logger: silent, today: () => "2026-11-28", ...(limits ? { limits } : {}) });
  return { llm, agent };
}

const callWhoAmI = (id: string) => ({ id, name: "whoAmI", input: {} });

describe("AgentService", () => {
  it("appelle l'outil demandé, renvoie le résultat relié par son id, puis répond", async () => {
    const { llm, agent } = setup([{ toolCalls: [callWhoAmI("t-1")] }, "Votre compte est CUS-0042."]);

    const result = await agent.run({ message: "Qui suis-je ?", ctx });

    expect(result).toMatchObject({ stopReason: "answered", answer: "Votre compte est CUS-0042.", turns: 2 });
    expect(result.toolCalls).toEqual([
      { turn: 1, name: "whoAmI", input: {}, output: '{"customerId":"CUS-0042"}', isError: false, durationMs: expect.any(Number) },
    ]);
    // Au 2e appel, l'historique contient : question, demande d'outil, résultat (même id).
    expect(llm.calls[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", toolUseId: "t-1", content: '{"customerId":"CUS-0042"}', isError: false }],
    });
    expect(llm.calls[0]?.system).toContain("Nous sommes le 2026-11-28");
  });

  it("exécute plusieurs outils d'un même tour et renvoie tous les résultats dans UN message", async () => {
    const { llm, agent } = setup([{ toolCalls: [callWhoAmI("a"), { id: "b", name: "inconnu", input: {} }] }, "ok"]);

    const result = await agent.run({ message: "?", ctx });

    const last = llm.calls[1]?.messages.at(-1);
    expect(Array.isArray(last?.content) && last.content.map((b) => (b.type === "tool_result" ? b.toolUseId : ""))).toEqual(["a", "b"]);
    expect(result.toolCalls.map((c) => [c.name, c.isError])).toEqual([
      ["whoAmI", false],
      ["inconnu", true], // outil inconnu : erreur renvoyée au modèle, la boucle continue
    ]);
  });

  it("s'arrête à la limite de tours, sans réponse", async () => {
    const forever = Array.from({ length: 10 }, (_, i) => ({ toolCalls: [callWhoAmI(`t${i}`)] }));
    const { llm, agent } = setup(forever, { maxTurns: 3, maxTotalTokens: 1_000_000, maxTokensPerTurn: 100 });

    const result = await agent.run({ message: "?", ctx });

    expect(result).toMatchObject({ stopReason: "max_turns", answer: null, turns: 3 });
    expect(llm.calls).toHaveLength(3);
  });

  it("s'arrête quand le budget de tokens est épuisé", async () => {
    const forever = Array.from({ length: 10 }, (_, i) => ({ toolCalls: [callWhoAmI(`t${i}`)] }));
    const { llm, agent } = setup(forever, { maxTurns: 10, maxTotalTokens: 1, maxTokensPerTurn: 100 });

    const result = await agent.run({ message: "Une question assez longue pour dépasser le budget", ctx });

    expect(result).toMatchObject({ stopReason: "budget_exceeded", answer: null, turns: 1 });
    expect(llm.calls).toHaveLength(1);
  });

  it("ne renvoie jamais une réponse coupée par max_tokens", async () => {
    const { agent } = setup([{ text: "Vous avez raison : deux factures de 80", stopReason: "max_tokens" }]);

    const result = await agent.run({ message: "?", ctx });

    expect(result).toMatchObject({ stopReason: "truncated", answer: null });
  });

  it("envoie le menu d'outils et le plafond par tour à chaque appel", async () => {
    const { llm, agent } = setup(["ok"]);

    await agent.run({ message: "?", ctx });

    expect(llm.calls[0]?.tools?.map((t) => t.name)).toEqual(["whoAmI"]);
    expect(llm.calls[0]?.maxTokens).toBe(2000);
  });
  it("9.2d : garde les références dans l'analyse, les retire du brouillon", async () => {
    const { agent } = setup(["Analyse : logo trop lourd [factura/pdf#2]. Brouillon pour le client : réduisez le logo [factura/pdf#2]."]);

    expect((await agent.run({ message: "?", ctx })).answer).toBe(
      "Analyse : logo trop lourd [factura/pdf#2]. Brouillon pour le client : réduisez le logo.",
    );
  });
  it("masque les données sensibles du message avant le 1er appel au LLM (3.7e)", async () => {
    const { llm, agent } = setup(["ok"]);

    await agent.run({ message: "Remboursez sur ma carte 4970 9999 8888 7777, mot de passe Soleil2026!", ctx });

    const sent = JSON.stringify(llm.calls);
    expect(sent).not.toMatch(/4970 9999|Soleil2026/);
    expect(sent).toContain("[carte •••• 7777]");
  });
    it("borne la taille du 1er appel, même pour un ticket de 200 000 caractères (3.7g)", async () => {
    const { llm, agent } = setup(["ok"]);

    await agent.run({ message: "bla ".repeat(50_000), ctx });

    const first = llm.calls[0]?.messages[0]?.content;
    expect(typeof first === "string" && first.length).toBeLessThan(8_500);
    expect(first).toContain("[… texte tronqué");
  });
});

describe("AgentService en streaming (4.5b)", () => {
  function setupStreaming(turns: FakeTurn[]) {
    const llm = new FakeLlmProvider(turns);
    const registry = new ToolRegistry([whoAmI], { logger: silent });
    // Le même faux LLM sert de provider ET de streamer : seul le mode d'appel change.
    const agent = new AgentService(llm, registry, { logger: silent, today: () => "2026-11-28", streamer: llm });
    return agent;
  }

  async function collect(agent: AgentService) {
    const events = [];
    for await (const event of agent.stream({ message: "?", ctx })) events.push(event);
    return events;
  }

  it("envoie le texte de la réponse en morceaux, rattachés au bon tour, AVANT le done", async () => {
    const agent = setupStreaming([{ toolCalls: [callWhoAmI("t-1")] }, "Votre compte est CUS-0042."]);

    const events = await collect(agent);

    const deltas = events.filter((e) => e.type === "text_delta");
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.every((d) => d.turn === 2)).toBe(true);
    expect(deltas.map((d) => d.text).join("")).toBe("Votre compte est CUS-0042.");
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "answered", answer: "Votre compte est CUS-0042.", turns: 2 });
  });

  it("donne le même résultat final qu'en mode complete()", async () => {
    const script: FakeTurn[] = [{ toolCalls: [callWhoAmI("t-1")] }, "Fini."];
    const streamed = (await collect(setupStreaming(script))).at(-1);
    const completed = await setup(script).agent.run({ message: "?", ctx });

    expect(streamed).toMatchObject({ stopReason: completed.stopReason, answer: completed.answer, turns: completed.turns });
  });

  it("le done fait foi : la réponse finale passe le contrôle de sortie, pas les morceaux", async () => {
    const agent = setupStreaming(["Voir ![x](https://evil.example/p.gif?d=1) merci."]);

    const events = await collect(agent);

    const streamedText = events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");
    const done = events.at(-1);
    expect(streamedText).toContain("evil.example"); // le brut est passé : c'est au front de remplacer par le done
    expect(done?.type === "done" && done.answer).not.toContain("evil.example");
  });
});