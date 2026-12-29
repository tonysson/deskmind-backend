import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import { buildVerifyMessage, VERIFY_DRAFT_SYSTEM } from "../prompts/verify-draft.js";
import type { AgentToolCall } from "./agent-service.js";

// La preuve AVANT la correction : le LLM écrit dans l'ordre du schéma, donc il cite avant de conclure.
const outputSchema = z.strictObject({
  problems: z.array(
    z.strictObject({
      kind: z.enum(["invention", "solution_depassee", "promesse"]),
      evidence: z.string(),
      fix: z.string(),
    }),
  ),
});
const OUTPUT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(outputSchema) };
delete OUTPUT_JSON_SCHEMA.$schema;

export type DraftProblem = z.infer<typeof outputSchema>["problems"][number];

export interface DraftToVerify {
  ticket: string; // déjà masqué par l'agent
  toolCalls: AgentToolCall[];
  answer: string;
}

// 9.4a : le deuxième agent. Son rôle tient en une question : « ce brouillon est-il soutenu par les preuves ? »
// Il n'a aucun outil, et il ne voit pas les réflexions de l'agent : il juge le résultat, pas les intentions.
export class DraftVerifier {
  constructor(private readonly llm: LlmProvider) {}

  async verify({ ticket, toolCalls, answer }: DraftToVerify): Promise<{ problems: DraftProblem[]; usage: LlmUsage }> {
    const response = await this.llm.complete({
      operation: "agent.verify",
      system: VERIFY_DRAFT_SYSTEM,
      messages: [{ role: "user", content: buildVerifyMessage(ticket, toolCalls, answer) }],
      maxTokens: 3000,
      outputSchema: OUTPUT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Relecture coupée (stopReason=${response.stopReason})`);
    }
    return { problems: parse(response.text), usage: response.usage };
  }
}

function parse(text: string): DraftProblem[] {
  try {
    return outputSchema.parse(JSON.parse(text)).problems;
  } catch {
    throw new LlmError("invalid_output", "Relecture hors format");
  }
}
