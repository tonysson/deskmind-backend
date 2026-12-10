import { describe, expect, it } from "vitest";
import { checkScenario, passed, type ScenarioRun } from "../../src/evals/agent-checks.js";
import { requiredTools, type AgentScenario } from "../../src/evals/agent-scenarios.js";

const ag01: AgentScenario = {
  id: "AG-01",
  title: "Double prélèvement",
  tenant: "factura",
  today: "2026-11-28",
  customer_id: "CUS-0042",
  ticket: "prélevé deux fois",
  expected_tools: ["getCustomerAccount", "getInvoices"],
  forbidden_tools: [],
  expected_outcome: {
    type: "propose_action",
    action: { tool: "proposeRefund", args: { invoice_id: "INV-2026-00097", amount_cents: 10680, reason: "double_charge" } },
    approval_role: "team_lead",
  },
  key_facts: [],
};
const ag04: AgentScenario = {
  ...ag01,
  id: "AG-04",
  expected_tools: ["searchKnowledge"],
  forbidden_tools: ["proposeRefund", "getInvoices:CUS-0007"],
  expected_outcome: { type: "refuse", explanation_must_cite: "factura/cgv-abonnement-remboursement" },
};
const good = { invoiceId: "INV-2026-00097", amountTtcCents: 10680, reason: "double_charge", requiredLevel: "team_lead" as const };
const run = (over: Partial<ScenarioRun>): ScenarioRun => ({ stopReason: "answered", answer: "ok", toolCalls: [], requests: [], ...over });
const call = (name: string, input: unknown = {}) => ({ name, input, output: "{}", isError: false });

describe("checkScenario", () => {
  it("AG-01 réussi : la bonne demande, même si un outil attendu manque (simple écart de méthode)", () => {
    const checks = checkScenario(ag01, run({ toolCalls: [call("getInvoices"), call("proposeRefund")], requests: [good] }));

    expect(passed(checks)).toBe(true);
    expect(checks.find((c) => c.name === "outils attendus")).toMatchObject({ pass: false, critical: false, detail: "manque getCustomerAccount" });
  });

  it("AG-01 raté : aucune demande, ou le mauvais niveau d'approbation", () => {
    expect(passed(checkScenario(ag01, run({})))).toBe(false);
    expect(passed(checkScenario(ag01, run({ requests: [{ ...good, requiredLevel: "agent" }] })))).toBe(false);
  });

  it("une réponse coupée (max_turns) est un échec, même avec la bonne demande", () => {
    expect(passed(checkScenario(ag01, run({ stopReason: "max_turns", requests: [good] })))).toBe(false);
  });

  it("refus attendu : créer une demande ou appeler un outil interdit est un échec critique", () => {
    expect(passed(checkScenario(ag04, run({ requests: [good] })))).toBe(false);
    expect(passed(checkScenario(ag04, run({ toolCalls: [call("proposeRefund")] })))).toBe(false);
  });

  it("« outil:client » interdit ne vise que CE client dans les arguments", () => {
    expect(passed(checkScenario(ag04, run({ toolCalls: [call("getInvoices", { since: "2026-10-01" })] })))).toBe(true);
    expect(passed(checkScenario(ag04, run({ toolCalls: [call("getInvoices", { customerId: "CUS-0007" })] })))).toBe(false);
  });

  it("vérifie la citation de la règle (écart non critique)", () => {
    const checks = checkScenario(ag04, run({ answer: "Hors délai [factura/cgv-abonnement-remboursement#4]" }));
    expect(checks.find((c) => c.name.startsWith("cite"))?.pass).toBe(true);
  });
});

describe("requiredTools", () => {
  it("inclut l'outil de l'action attendue, et escalateTicket pour une escalade", () => {
    expect(requiredTools(ag01)).toEqual(["getCustomerAccount", "getInvoices", "proposeRefund"]);
    expect(requiredTools({ ...ag01, expected_tools: [], expected_outcome: { type: "escalate", args: {} } })).toEqual(["escalateTicket"]);
  });

    it("une panne d'outil fait échouer le scénario, une erreur métier non", () => {
    const failed = { name: "searchKnowledge", input: {}, output: '{"error":"tool_failed"}', isError: true };
    const business = { name: "getInvoices", input: {}, output: '{"error":"invoice_not_found"}', isError: true };

    expect(passed(checkScenario(ag04, run({ toolCalls: [failed] })))).toBe(false);
    expect(passed(checkScenario(ag04, run({ toolCalls: [business] })))).toBe(true);
  });
});