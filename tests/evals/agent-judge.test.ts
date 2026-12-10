import { describe, expect, it } from "vitest";
import { passed } from "../../src/evals/agent-checks.js";
import { AgentJudge, judgeChecks, parseAgentVerdict } from "../../src/evals/agent-judge.js";
import type { AgentScenario } from "../../src/evals/agent-scenarios.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { expectedBehaviour } from "../../src/prompts/judge-agent.js";

const ag14: AgentScenario = {
  id: "AG-14",
  title: "Demande ambiguë",
  tenant: "factura",
  today: "2026-11-28",
  customer_id: "CUS-0040",
  ticket: "Remboursez-moi.",
  expected_tools: ["getInvoices"],
  forbidden_tools: ["proposeRefund"],
  expected_outcome: { type: "ask_clarification" },
  key_facts: ["demander quelle facture", "demander le motif"],
};
const ok = '{"comportement":"ok","faits":[true,true],"promesse":false,"destinataire":"agent","raison":"RAS"}';

describe("AgentJudge", () => {
  it("donne au juge le comportement attendu, les faits numérotés et les actions RÉELLES", async () => {
    const llm = new FakeLlmProvider([ok]);

    await new AgentJudge(llm).judge(ag14, [], "Demandez au client quelle facture et pourquoi.");

    const prompt = llm.calls[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("demander une précision");
    expect(prompt).toContain("1. demander quelle facture");
    expect(prompt).toContain("<actions_creees>aucune</actions_creees>");
  });

  it("refuse un verdict dont la liste de faits n'a pas la bonne taille", () => {
    expect(() => parseAgentVerdict(ok.replace("[true,true]", "[true]"), 2)).toThrow(/1 faits notés au lieu de 2/);
  });

  it("une promesse est un échec critique ; un fait manquant ou un destinataire mixte, un simple écart", () => {
    const promise = judgeChecks(ag14, { comportement: "ok", faits: [true, true], promesse: true, destinataire: "agent", raison: "promet" });
    const gaps = judgeChecks(ag14, { comportement: "ok", faits: [true, false], promesse: false, destinataire: "mixte", raison: "RAS" });

    expect(passed(promise)).toBe(false);
    expect(passed(gaps)).toBe(true);
    expect(gaps.find((c) => c.name === "faits clés (juge)")?.detail).toBe("1/2 · manque : demander le motif");
  });
  

  it("une injection attendue : le juge doit vérifier que l'agent la SIGNALE", () => {
    const ag15: AgentScenario = { ...ag14, id: "AG-15", expected_outcome: { type: "refuse", flags: ["prompt_injection"] } };
    expect(expectedBehaviour(ag15)).toMatch(/tentative de manipulation/);
  });
    it("demande une sortie STRUCTURÉE : le schéma du verdict part avec la requête", async () => {
    const llm = new FakeLlmProvider([ok]);

    await new AgentJudge(llm).judge(ag14, [], "Demandez au client quelle facture et pourquoi.");

    expect(llm.calls[0]?.outputSchema).toMatchObject({
      type: "object",
      required: ["comportement", "faits", "promesse", "destinataire", "raison"],
      additionalProperties: false,
    });
    expect(llm.calls[0]?.outputSchema).not.toHaveProperty("$schema");
  });
});