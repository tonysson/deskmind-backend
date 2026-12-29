import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { buildGradeMessage, GRADE_ANSWER_SYSTEM } from "../prompts/grade-answer.js";

const outputSchema = z.strictObject({
  problemes: z.array(z.strictObject({ probleme: z.string(), idee_principale: z.string(), dans_le_brouillon: z.boolean() })), // 9.5b-2
});
const OUTPUT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(outputSchema) };
delete OUTPUT_JSON_SCHEMA.$schema;

export interface AnswerGrade {
  ok: boolean; // la note : bonne ou mauvaise, rien entre les deux
  forgotten: string[]; // les idées principales que le client ne verra pas
}

// 9.5b : le NOTEUR. Il note une réponse déjà donnée ; il ne la corrige pas.
// Le LLM remplit la liste, et c'est le CODE qui donne la note : une idée principale oubliée, et la réponse est mauvaise.
export class AnswerGrader {
  constructor(private readonly llm: LlmProvider) {}

  async grade(answer: string): Promise<AnswerGrade> {
    const response = await this.llm.complete({
      operation: "quality.grade",
      system: GRADE_ANSWER_SYSTEM,
      messages: [{ role: "user", content: buildGradeMessage(answer) }],
      maxTokens: 3000,
      outputSchema: OUTPUT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") throw new LlmError("invalid_output", `Note coupée (stopReason=${response.stopReason})`);
    const forgotten = parse(response.text).filter((p) => !p.dans_le_brouillon).map((p) => p.idee_principale);
    return { ok: forgotten.length === 0, forgotten };
  }
}

function parse(text: string) {
  try {
    return outputSchema.parse(JSON.parse(text)).problemes;
  } catch {
    throw new LlmError("invalid_output", "Note hors format"); // jamais une note devinée
  }
}