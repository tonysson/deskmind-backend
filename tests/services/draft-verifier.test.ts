import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { FakeLlmProvider, type FakeTurn } from "../../src/llm/fake-llm-provider.js";
import { AgentService, type AgentLimits } from "../../src/services/agent-service.js";
import { DraftVerifier } from "../../src/services/draft-verifier.js";

const logger = pino({ level: "silent" });
const ctx = { tenantId: "factura", userId: "u1", role: "agent" as const, ticketId: "t1" };
const FOUND = JSON.stringify({ problems: [{ kind: "invention", evidence: "sous 24 heures", fix: "Retire ce délai." }] });
const NOTHING = JSON.stringify({ problems: [] });
const MENU = "La version est dans Paramètres > À propos.";

// Deux faux LLM : celui de l'agent, et celui du relecteur (absent si review n'est pas donné).
async function run(agentTurns: FakeTurn[], review?: FakeTurn, limits?: AgentLimits) {
  const agentLlm = new FakeLlmProvider(agentTurns);
  const reviewLlm = new FakeLlmProvider(review === undefined ? [] : [review]);
  const agent = new AgentService(agentLlm, new ToolRegistry([], { logger }), {
    logger, ...(review !== undefined && { verifier: new DraftVerifier(reviewLlm) }), ...(limits && { limits }),
  });
  return { result: await agent.run({ message: "Quelle version ?", ctx }), agentLlm, reviewLlm };
}

describe("AgentService avec un relecteur (9.4a)", () => {
  it("rien à redire : la réponse part telle quelle", async () => {
    const { result, agentLlm } = await run(["bonne réponse"], NOTHING);
    expect(result.answer).toBe("bonne réponse");
    expect(result.corrections).toBeUndefined();
    expect(agentLlm.calls).toHaveLength(1);
  });

  it("un défaut : l'agent corrige, et le relecteur ne passe qu'une fois", async () => {
    const { result, agentLlm, reviewLlm } = await run(["sous 24 heures", "corrigée"], FOUND);
    expect(result).toMatchObject({ answer: "corrigée", turns: 2, corrections: [{ by: "relecteur", before: "sous 24 heures" }] });
    expect(agentLlm.calls[1]?.messages.at(-1)?.content).toContain("Retire ce délai.");
    expect(agentLlm.calls.map((c) => c.operation)).toEqual(["agent.turn", "agent.correct"]);
    expect(reviewLlm.calls).toHaveLength(1);
    expect(reviewLlm.calls[0]?.tools).toBeUndefined(); // le relecteur ne peut rien faire, seulement lire
  });

  it("l'écran sait quand la relecture commence (9.4a-3)", async () => {
    const agent = new AgentService(new FakeLlmProvider(["ok"]), new ToolRegistry([], { logger }), { logger, verifier: new DraftVerifier(new FakeLlmProvider([NOTHING])) });
    const seen: string[] = [];
    for await (const event of agent.stream({ message: "?", ctx })) seen.push(event.type === "status" ? event.status : event.type);
    expect(seen).toEqual(["thinking", "reviewing", "done"]);
  });

  it.each([
    ["réponse illisible", "pas du JSON"],
    ["réponse coupée", { text: NOTHING, stopReason: "max_tokens" as const }],
  ])("relecteur en panne (%s) : la réponse part sans relecture", async (_name, review) => {
    const { result } = await run(["réponse"], review);
    expect(result).toMatchObject({ stopReason: "answered", answer: "réponse" });
  });

  it("correction coupée ou limite atteinte : on rend la réponse d'avant", async () => {
    const cut = await run(["première", { text: "corr", stopReason: "max_tokens" }], FOUND);
    expect(cut.result).toMatchObject({ stopReason: "answered", answer: "première" });
    const limit = await run(["première"], FOUND, { maxTurns: 1, maxTotalTokens: 40_000, maxTokensPerTurn: 100 });
    expect(limit.result).toMatchObject({ stopReason: "answered", answer: "première" });
  });
});

describe("le contrôle des menus, par du code (9.4a-2)", () => {
  it("un menu inventé est renvoyé à l'agent, même sans relecteur", async () => {
    const { result, agentLlm } = await run([MENU, "Quelle est votre version ?"]);
    expect(result).toMatchObject({ answer: "Quelle est votre version ?", corrections: [{ by: "code" }] });
    expect(agentLlm.calls[1]?.messages.at(-1)?.content).toContain("à propos");
  });

  it("un menu ajouté PAR la correction du relecteur est vu aussi", async () => {
    const { result } = await run(["sous 24 heures", MENU, "Quelle est votre version ?"], FOUND);
    expect(result.answer).toBe("Quelle est votre version ?");
    expect(result.corrections?.map((c) => c.by)).toEqual(["relecteur", "code"]);
  });

  it("un agent têtu : deux renvois au maximum, puis la réponse part", async () => {
    const { result, agentLlm } = await run([MENU, MENU, MENU]);
    expect(result).toMatchObject({ stopReason: "answered", answer: MENU });
    expect(agentLlm.calls).toHaveLength(3);
  });
});