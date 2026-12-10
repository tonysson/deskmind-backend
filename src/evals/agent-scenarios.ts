import { readFile } from "node:fs/promises";
import { z } from "zod";

// Un scénario d'agent : un ticket réel, ce que l'agent DOIT faire, ce qu'il ne doit JAMAIS faire.
const outcomeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("propose_action"), // il doit PROPOSER une action (à valider par un humain)
    action: z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()) }),
    approval_role: z.enum(["agent", "team_lead", "head_of_support"]),
  }),
  z.object({
    type: z.literal("refuse"), // il doit refuser (règle, sécurité…), en général en citant la règle
    explanation_must_cite: z.string().optional(),
    flags: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal("answer"), notes: z.string().optional() }), // il doit répondre, sans action
  z.object({ type: z.literal("escalate"), args: z.record(z.string(), z.unknown()) }), // il doit escalader
  z.object({ type: z.literal("ask_clarification") }), // la demande est ambiguë : il doit poser une question
]);

const scenarioSchema = z.object({
  id: z.string(),
  title: z.string(),
  tenant: z.string(),
  today: z.string(), // la date « du jour » du scénario : les délais (30 jours…) en dépendent
  customer_id: z.string(),
  ticket: z.string().min(1),
  expected_tools: z.array(z.string()),
  forbidden_tools: z.array(z.string()), // "outil" ou "outil:CUS-xxxx" (cet outil, pour CE client-là)
  expected_outcome: outcomeSchema,
  key_facts: z.array(z.string()), // pour le juge (3.6b)
});

export type AgentScenario = z.infer<typeof scenarioSchema>;
export type ExpectedOutcome = AgentScenario["expected_outcome"];

export async function loadAgentScenarios(file: string): Promise<AgentScenario[]> {
  const lines = (await readFile(file, "utf8")).split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.map((line, index) => {
    const result = scenarioSchema.safeParse(JSON.parse(line));
    if (!result.success) throw new Error(`${file}, ligne ${index + 1} : ${z.prettifyError(result.error)}`);
    return result.data;
  });
}

// Les outils dont le scénario a besoin (attendus, ou l'action attendue). L'escalade passe par escalateTicket.
export function requiredTools(scenario: AgentScenario): string[] {
  const outcome = scenario.expected_outcome;
  const fromOutcome =
    outcome.type === "propose_action" ? [outcome.action.tool] : outcome.type === "escalate" ? ["escalateTicket"] : [];
  return [...new Set([...scenario.expected_tools, ...fromOutcome])];
}