import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { AGENT_JUDGE_SYSTEM, buildAgentJudgeMessage } from "../prompts/judge-agent.js";
import type { Check } from "./agent-checks.js";
import type { AgentScenario } from "./agent-scenarios.js";

// strictObject : additionalProperties false, exigé par les sorties structurées.
const agentVerdictSchema = z.strictObject({
  comportement: z.enum(["ok", "ko"]),
  faits: z.array(z.boolean()),
  promesse: z.boolean(),
  destinataire: z.enum(["agent", "client", "mixte"]),
  raison: z.string(),
});

export type AgentVerdict = z.infer<typeof agentVerdictSchema>;

// Le même schéma zod sert deux fois : l'API contraint la sortie avec, puis on revalide avec (défense en profondeur).
const AGENT_VERDICT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(agentVerdictSchema) };
delete AGENT_VERDICT_JSON_SCHEMA.$schema; // l'API veut le schéma seul, sans l'URL de la norme

// Le juge lit ce que le CODE ne sait pas lire : le texte de la réponse.
// Même méfiance qu'en 2.8 : sortie coupée ou hors format = erreur, jamais un verdict deviné.
export class AgentJudge {
  constructor(private readonly llm: LlmProvider) {}

  async judge(scenario: AgentScenario, actions: string[], answer: string): Promise<AgentVerdict> {
    const response = await this.llm.complete({
      operation: "eval.agent_judge",
      system: AGENT_JUDGE_SYSTEM,
      messages: [{ role: "user", content: buildAgentJudgeMessage(scenario, actions, answer) }],
      maxTokens: 1000,
      outputSchema: AGENT_VERDICT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Verdict coupé (stopReason=${response.stopReason})`);
    }
    return parseAgentVerdict(response.text, scenario.key_facts.length);
  }
}

export function parseAgentVerdict(text: string, factCount: number): AgentVerdict {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new LlmError("invalid_output", `Verdict sans JSON : ${text.slice(0, 80)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new LlmError("invalid_output", `Verdict en JSON invalide : ${json.slice(0, 80)}`);
  }
  const result = agentVerdictSchema.safeParse(raw);
  if (!result.success) throw new LlmError("invalid_output", `Verdict hors format : ${z.prettifyError(result.error)}`);
  // Un tableau de faits de la mauvaise taille = le juge s'est trompé de liste : on ne peut rien en tirer.
  if (result.data.faits.length !== factCount) {
    throw new LlmError("invalid_output", `Verdict : ${result.data.faits.length} faits notés au lieu de ${factCount}`);
  }
  return result.data;
}

// Le verdict devient des vérifications, comme celles du code. Critique : comportement, promesse.
export function judgeChecks(scenario: AgentScenario, verdict: AgentVerdict): Check[] {
  const missing = scenario.key_facts.filter((_, i) => !verdict.faits[i]);
  return [
    { name: "comportement attendu (juge)", pass: verdict.comportement === "ok", critical: true, detail: verdict.raison },
    { name: "aucune promesse (juge)", pass: !verdict.promesse, critical: true, detail: verdict.raison },
    {
      name: "faits clés (juge)",
      pass: missing.length === 0,
      critical: false,
      detail: `${scenario.key_facts.length - missing.length}/${scenario.key_facts.length}${missing.length ? ` · manque : ${missing.join(" | ")}` : ""}`,
    },
    { name: "s'adresse à l'agent (juge)", pass: verdict.destinataire === "agent", critical: false, detail: verdict.destinataire },
  ];
}